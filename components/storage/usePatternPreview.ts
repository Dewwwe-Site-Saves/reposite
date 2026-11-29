'use client';

import { useEffect, useState } from 'react';
import type { PatternPreview } from '@/lib/storage-preview';

export type PreviewState =
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'done'; preview: PatternPreview }
    | { status: 'invalid'; message: string };

/** What a pattern matches in the local copies today, asked once the typing pauses. A newer pattern cancels the request of the previous one. */
export function usePatternPreview(pattern: string, delayMs = 400): PreviewState {
    const [state, setState] = useState<PreviewState>({ status: 'idle' });
    const trimmed = pattern.trim();

    useEffect(() => {
        if (!trimmed) {
            setState({ status: 'idle' });
            return;
        }
        const controller = new AbortController();
        setState({ status: 'loading' });
        const timer = setTimeout(async () => {
            try {
                const res = await fetch(
                    `/api/storage/preview?pattern=${encodeURIComponent(trimmed)}`,
                    { signal: controller.signal },
                );
                const data = await res.json().catch(() => ({}));
                if (res.ok) setState({ status: 'done', preview: data });
                else setState({ status: 'invalid', message: cleanMessage(data.error) });
            } catch {
                if (!controller.signal.aborted) setState({ status: 'idle' });
            }
        }, delayMs);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [trimmed, delayMs]);

    return state;
}

/** `input: Write the path…` → `Write the path…`: the field is obvious next to it. */
function cleanMessage(error: unknown): string {
    return typeof error === 'string' ? error.replace(/^[\w.]+: /, '') : 'Invalid path';
}
