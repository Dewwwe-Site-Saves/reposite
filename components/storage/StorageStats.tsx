import { formatSize } from '@/lib/format';

export interface StatCard {
    label: string;
    value: string;
    detail: string;
    tone?: 'warning';
}

/** Three figures above a list of large files, each in its own card. */
export function StorageStats({ cards }: { cards: StatCard[] }) {
    return (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {cards.map((card) => (
                <div
                    key={card.label}
                    className="flex min-w-0 flex-col gap-0.5 rounded-surface bg-card px-4 py-3.5"
                >
                    <span className="text-xs text-muted-foreground">{card.label}</span>
                    <span
                        className={`text-xl font-semibold tabular-nums ${card.tone === 'warning' ? 'text-warning' : ''}`}
                    >
                        {card.value}
                    </span>
                    <span className="text-xs text-muted-foreground">{card.detail}</span>
                </div>
            ))}
        </div>
    );
}

/** `+84.0 MB`, `-1.2 MB`, `±0 B`: a change in size. */
export function formatGrowth(bytes: number): string {
    if (bytes === 0) return '±0 B';
    return `${bytes > 0 ? '+' : '-'}${formatSize(Math.abs(bytes))}`;
}

export function plural(count: number, unit: string): string {
    return `${count.toLocaleString('en-US')} ${unit}${count === 1 ? '' : 's'}`;
}
