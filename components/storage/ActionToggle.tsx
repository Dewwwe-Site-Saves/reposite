'use client';

import type { StorageActionId } from '@/lib/constants';

const LABELS: Record<StorageActionId, { short: string; long: string }> = {
    exclude: { short: "Don't download", long: "Don't download" },
    localOnly: { short: "Don't push", long: "Don't push to GitHub" },
};

/** The two actions of a storage rule as a segmented control. */
export function ActionToggle({
    value,
    onChange,
    long = false,
}: {
    value: StorageActionId;
    onChange: (value: StorageActionId) => void;
    /** "Don't push to GitHub" in full, where there is room for it. */
    long?: boolean;
}) {
    return (
        <span
            role="radiogroup"
            aria-label="Action"
            className="inline-flex max-w-full flex-wrap gap-0.5 rounded-md bg-background p-0.5"
        >
            {(Object.keys(LABELS) as StorageActionId[]).map((action) => (
                <button
                    key={action}
                    type="button"
                    role="radio"
                    aria-checked={value === action}
                    onClick={() => onChange(action)}
                    className={`rounded-sm px-2 py-0.5 text-xs whitespace-nowrap transition-colors ${
                        value === action
                            ? 'bg-popover text-foreground'
                            : 'text-muted-foreground hover:text-foreground'
                    }`}
                >
                    {long ? LABELS[action].long : LABELS[action].short}
                </button>
            ))}
        </span>
    );
}

export function actionLabel(action: StorageActionId): string {
    return LABELS[action].long;
}
