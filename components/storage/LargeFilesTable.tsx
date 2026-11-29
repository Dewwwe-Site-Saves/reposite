'use client';

import { Badge } from '@/components/ui/badge';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { ExcludeMenu, type ExcludeTarget } from '@/components/storage/ExcludeMenu';
import type { StorageActionId } from '@/lib/constants';
import { formatSize } from '@/lib/format';

export interface LargeFileRow {
    key: string;
    /** As shown: relative to the web root for a site file. */
    path: string;
    sizeBytes: number;
    localOnly: boolean;
    overLimit: boolean;
    changed: boolean;
    /** Set on the page that lists every site. */
    domain?: string;
    /** What a rule would be made from; omitted for a file outside the web root (the dump). */
    exclude?: ExcludeTarget;
    /** The action of the rule in effect that takes the file in, when one does. */
    rule?: StorageActionId | null;
}

/** What a rule holds for a file and the last backup did not apply: the list shows that backup, a rule only counts from the next one. Null once the two agree. */
function pendingLabel(row: LargeFileRow): string | null {
    if (row.rule === 'exclude') return 'EXCLUDED FROM NEXT BACKUP';
    if (row.rule === 'localOnly' && !row.localOnly) return 'OFF GITHUB FROM NEXT BACKUP';
    return null;
}

/** The last cell of a row: the rule waiting for the next backup when there is one, since a second rule on the same file would only be refused, "Exclude…" otherwise. */
function ExcludeCell({ row }: { row: LargeFileRow }) {
    const pending = pendingLabel(row);
    if (pending) {
        return (
            <Badge
                variant="outline"
                className="text-muted-foreground"
                title="A rule already takes this file in. The list shows the last backup: the rule applies from the next one."
            >
                {pending}
            </Badge>
        );
    }
    return row.exclude ? <ExcludeMenu target={row.exclude} /> : null;
}

/** The largest files, biggest first, each with a bar scaled on the first one. */
export function LargeFilesTable({ rows }: { rows: LargeFileRow[] }) {
    const largest = rows[0]?.sizeBytes ?? 0;
    const withSite = rows.some((row) => row.domain);
    const withExclude = rows.some((row) => row.exclude);
    return (
        <div className="overflow-x-auto">
            <Table>
                <TableHeader>
                    <TableRow>
                        {withSite && <TableHead>Site</TableHead>}
                        <TableHead>File</TableHead>
                        <TableHead className="text-right">Size</TableHead>
                        <TableHead />
                        {withExclude && <TableHead />}
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {rows.map((row) => (
                        <TableRow key={row.key}>
                            {withSite && (
                                <TableCell className="whitespace-nowrap">{row.domain}</TableCell>
                            )}
                            <TableCell className="min-w-[14rem] font-mono text-xs break-all whitespace-normal">
                                {row.path}
                                <span className="mt-1 block h-1 overflow-hidden rounded-full bg-popover">
                                    <span
                                        className={`block h-full rounded-full ${row.overLimit ? 'bg-warning' : 'bg-primary'}`}
                                        style={{
                                            width: `${largest ? Math.max(2, (row.sizeBytes / largest) * 100) : 0}%`,
                                        }}
                                    />
                                </span>
                            </TableCell>
                            <TableCell
                                className={`text-right whitespace-nowrap tabular-nums ${row.overLimit ? 'font-medium text-warning' : ''}`}
                            >
                                {formatSize(row.sizeBytes)}
                            </TableCell>
                            <TableCell>
                                <span className="flex flex-wrap justify-end gap-1">
                                    {row.localOnly && (
                                        <Badge
                                            variant="warning"
                                            title={
                                                row.overLimit
                                                    ? "Over GitHub's 100 MB limit"
                                                    : 'Kept out of GitHub by a rule'
                                            }
                                        >
                                            NOT ON GITHUB
                                        </Badge>
                                    )}
                                    {row.changed && (
                                        <Badge
                                            variant="outline"
                                            className="border-primary/30 text-primary"
                                            title="New or modified in the last backup"
                                        >
                                            CHANGED
                                        </Badge>
                                    )}
                                </span>
                            </TableCell>
                            {withExclude && (
                                <TableCell className="text-right">
                                    <ExcludeCell row={row} />
                                </TableCell>
                            )}
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
        </div>
    );
}
