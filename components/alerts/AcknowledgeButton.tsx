'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import type { AlertTarget } from '@/lib/db';

/** Acknowledges the alerts of `target`, then lets the page load again: the list, its tabs and the badge of the sidebar all come from the server. */
export function AcknowledgeButton({ target, label }: { target: AlertTarget; label: string }) {
    const router = useRouter();
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function handleAcknowledge() {
        setSubmitting(true);
        setError(null);
        try {
            const res = await fetch('/api/alerts/acknowledge', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(target),
            });
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                setError(data.error || 'Could not acknowledge');
            }
            router.refresh();
        } catch {
            setError('Could not acknowledge');
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <div className="flex items-center justify-end gap-3">
            {error && <span className="text-sm text-destructive">{error}</span>}
            <Button variant="outline" size="sm" onClick={handleAcknowledge} disabled={submitting}>
                {label}
            </Button>
        </div>
    );
}
