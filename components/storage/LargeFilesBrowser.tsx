'use client';

import { useState } from 'react';
import { LargeFilesTable, type LargeFileRow } from '@/components/storage/LargeFilesTable';

type Filter = 'all' | 'localOnly' | 'changed';

const MIN_SIZES = [
    { label: 'Any size', bytes: 0 },
    { label: 'Over 10 MB', bytes: 10 * 1024 * 1024 },
    { label: 'Over 50 MB', bytes: 50 * 1024 * 1024 },
    { label: 'Over 100 MB', bytes: 100 * 1024 * 1024 },
];

/** The largest files of every site, with the filters of the page. */
export function LargeFilesBrowser({ rows }: { rows: LargeFileRow[] }) {
    const [filter, setFilter] = useState<Filter>('all');
    const [minBytes, setMinBytes] = useState(0);
    const counts = {
        all: rows.length,
        localOnly: rows.filter((row) => row.localOnly).length,
        changed: rows.filter((row) => row.changed).length,
    };
    const shown = rows.filter(
        (row) =>
            row.sizeBytes >= minBytes &&
            (filter === 'all' ||
                (filter === 'localOnly' && row.localOnly) ||
                (filter === 'changed' && row.changed)),
    );
    const pills: { id: Filter; label: string }[] = [
        { id: 'all', label: 'All' },
        { id: 'localOnly', label: 'Not on GitHub' },
        { id: 'changed', label: 'Changed in last backup' },
    ];

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                {pills.map((pill) => (
                    <button
                        key={pill.id}
                        type="button"
                        aria-pressed={filter === pill.id}
                        onClick={() => setFilter(pill.id)}
                        className={`rounded-full border border-border px-3 py-1 text-xs transition-colors ${
                            filter === pill.id
                                ? 'bg-popover text-foreground'
                                : 'text-muted-foreground hover:text-foreground'
                        }`}
                    >
                        {pill.label} <span className="tabular-nums">{counts[pill.id]}</span>
                    </button>
                ))}
                <select
                    aria-label="Minimum size"
                    value={minBytes}
                    onChange={(event) => setMinBytes(Number(event.target.value))}
                    className="ml-auto rounded-md border border-border bg-background px-2 py-1 text-xs"
                >
                    {MIN_SIZES.map((size) => (
                        <option key={size.bytes} value={size.bytes}>
                            {size.label}
                        </option>
                    ))}
                </select>
            </div>
            {shown.length > 0 ? (
                <LargeFilesTable rows={shown} />
            ) : (
                <p className="py-6 text-center text-sm text-muted-foreground">
                    No file matches these filters.
                </p>
            )}
        </div>
    );
}
