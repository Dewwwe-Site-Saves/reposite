import { NextResponse } from 'next/server';
import { apiHandler } from '@/lib/api';
import { getOpenAlertSummary, listActiveJobs } from '@/lib/db';

export const dynamic = 'force-dynamic';

/** Polled by the UI: what is executing, what waits in the queue, and where the open alerts stand. */
export const GET = apiHandler(async () => {
    const [active, alerts] = await Promise.all([listActiveJobs(), getOpenAlertSummary()]);
    return NextResponse.json({
        running: active.filter((b) => b.status === 'running'),
        pending: active.filter((b) => b.status === 'pending'),
        alerts,
    });
});
