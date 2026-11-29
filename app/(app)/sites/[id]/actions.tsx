'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';

export function SiteDetailActions({ siteId }: { siteId: number }) {
    const router = useRouter();
    const [deleting, setDeleting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function handleDelete() {
        if (!confirm('Are you sure you want to delete this site? All backup history will be lost.'))
            return;

        setDeleting(true);
        setError(null);
        try {
            const res = await fetch(`/api/sites/${siteId}`, { method: 'DELETE' });
            if (res.ok) {
                router.push('/sites');
                router.refresh();
                return;
            }
            const data = await res.json().catch(() => ({}));
            setError(data.error || 'Could not delete the site');
        } catch {
            setError('Could not delete the site');
        }
        setDeleting(false);
    }

    return (
        <>
            {error && (
                <span role="alert" className="self-center text-sm text-destructive">
                    {error}
                </span>
            )}
            <Button variant="destructive" size="default" onClick={handleDelete} disabled={deleting}>
                {deleting ? 'Deleting...' : 'Delete'}
            </Button>
        </>
    );
}
