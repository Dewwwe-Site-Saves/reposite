'use client';

import { formatSize } from '@/lib/format';
import type { PreviewState } from '@/components/storage/usePatternPreview';

function count(value: number, unit: string): string {
    return `${value} ${unit}${value === 1 ? '' : 's'}`;
}

/** One line under a path field: what it matches today, or why it is refused. */
export function PatternPreviewLine({ state }: { state: PreviewState }) {
    if (state.status === 'idle') return null;
    if (state.status === 'loading') {
        return <p className="text-xs text-muted-foreground">Looking in the local copies…</p>;
    }
    if (state.status === 'invalid') {
        return <p className="text-xs text-destructive">{state.message}</p>;
    }
    const { preview } = state;
    if (preview.files === 0) {
        return (
            <p className="text-xs text-muted-foreground">
                Matches nothing in the local copies today
            </p>
        );
    }
    return (
        <p className="text-xs text-muted-foreground">
            Matches {count(preview.sites.length, 'site')} · {count(preview.files, 'file')} ·{' '}
            {formatSize(preview.bytes)} in the local copies today
        </p>
    );
}

/** The sites behind the line above, largest first. */
export function PatternPreviewSites({ state, limit = 5 }: { state: PreviewState; limit?: number }) {
    if (state.status !== 'done' || state.preview.sites.length === 0) return null;
    const { sites } = state.preview;
    return (
        <ul className="flex flex-col gap-1 rounded-md bg-background px-3.5 py-3 text-xs">
            {sites.slice(0, limit).map((site) => (
                <li key={site.siteId} className="flex justify-between gap-3">
                    <span className="min-w-0 break-all">{site.domain}</span>
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                        {count(site.files, 'file')} · {formatSize(site.bytes)}
                    </span>
                </li>
            ))}
            {sites.length > limit && (
                <li className="text-muted-foreground">
                    and {count(sites.length - limit, 'other site')}
                </li>
            )}
        </ul>
    );
}
