import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AcknowledgeButton } from '@/components/alerts/AcknowledgeButton';
import { AlertsTable } from '@/components/alerts/AlertsTable';
import { PageHeader } from '@/components/PageHeader';
import { Pagination } from '@/components/Pagination';
import { Card, CardContent } from '@/components/ui/card';
import type { AlertView } from '@/lib/constants';
import { countAlerts, getOpenAlertSummary, listAlerts } from '@/lib/db';
import { getCurrentUser } from '@/lib/session';
import { alertsQuerySchema, type AlertsQuery } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Alerts' };

type SearchParams = Record<string, string | string[] | undefined>;

/** Tab and page from the URL; anything malformed falls back to the first page of the open alerts. */
function parseQuery(params: SearchParams): AlertsQuery {
    const raw = Object.fromEntries(
        ['view', 'page']
            .map((key) => [key, params[key]] as const)
            .filter(([, value]) => typeof value === 'string' && value !== ''),
    );
    const parsed = alertsQuerySchema.safeParse(raw);
    return parsed.success ? parsed.data : alertsQuerySchema.parse({});
}

/** A tab or a page of it. Defaults stay out of the URL. */
function alertsHref(view: AlertView, page = 1): string {
    const params = new URLSearchParams();
    if (view !== 'open') params.set('view', view);
    if (page > 1) params.set('page', String(page));
    const text = params.toString();
    return text ? `/alerts?${text}` : '/alerts';
}

/** Everything the app has to tell: what the mails carry, kept here whether a mail left or not. */
export default async function AlertsPage({
    searchParams,
}: {
    searchParams: Promise<SearchParams>;
}) {
    const query = parseQuery(await searchParams);
    const [alerts, counts, open, user] = await Promise.all([
        listAlerts(query),
        countAlerts(),
        getOpenAlertSummary(),
        getCurrentUser(),
    ]);
    // A page past the last one, reached by acknowledging everything it listed: back to the last that has rows.
    if (alerts.items.length === 0 && alerts.total > 0) {
        redirect(alertsHref(query.view, Math.ceil(alerts.total / alerts.pageSize)));
    }
    const canAcknowledge = user?.role === 'admin';
    const tabs: { view: AlertView; label: string }[] = [
        { view: 'open', label: 'Open' },
        { view: 'all', label: 'All' },
    ];

    return (
        <div className="space-y-6">
            <PageHeader
                title="Alerts"
                subtitle="Failed runs, interrupted backups and inventory changes: what the mails say, kept here whether a mail left or not."
                action={
                    canAcknowledge &&
                    open.newestId !== null && (
                        // Up to the newest alert this page knows of: one raised after it loaded has not been seen.
                        <AcknowledgeButton
                            target={{ upTo: open.newestId }}
                            label="Acknowledge all"
                        />
                    )
                }
            />

            <nav className="flex gap-1" aria-label="Alerts by state">
                {tabs.map((tab) => {
                    const current = query.view === tab.view;
                    // Open alerts call for attention as soon as there is one, selected or not.
                    const alert = tab.view === 'open' && counts.open > 0;
                    return (
                        <Link
                            key={tab.view}
                            href={alertsHref(tab.view)}
                            aria-current={current ? 'page' : undefined}
                            className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-sm no-underline transition-colors ${
                                current ? 'bg-popover' : 'hover:bg-popover/50'
                            } ${alert ? 'text-destructive' : current ? '' : 'text-muted-foreground'}`}
                        >
                            {tab.label}
                            <span
                                className={`rounded px-1.5 text-xs ${
                                    alert ? 'bg-destructive-tint' : 'text-muted-foreground'
                                }`}
                            >
                                {counts[tab.view]}
                            </span>
                        </Link>
                    );
                })}
            </nav>

            <Card>
                <CardContent className="p-0">
                    {alerts.items.length === 0 ? (
                        <div className="py-16 text-center text-muted-foreground">
                            <p>
                                {query.view === 'open'
                                    ? 'No open alert.'
                                    : 'No alert has been raised yet.'}
                            </p>
                        </div>
                    ) : (
                        <AlertsTable alerts={alerts.items} canAcknowledge={canAcknowledge} />
                    )}
                    <Pagination
                        page={alerts.page}
                        pageSize={alerts.pageSize}
                        total={alerts.total}
                        noun="alert"
                        href={(page) => alertsHref(query.view, page)}
                    />
                </CardContent>
            </Card>
        </div>
    );
}
