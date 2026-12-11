import { NextResponse } from 'next/server';
import { apiHandler, parseBody } from '@/lib/api';
import { acknowledgeAlerts } from '@/lib/db';
import { requireRole } from '@/lib/session';
import { acknowledgeAlertsSchema } from '@/lib/validation';

/** Acknowledges the alerts named in `ids`, or every open one up to `upTo`, in the name of the current user. */
export const POST = apiHandler(async (request: Request) => {
    const user = await requireRole('admin');
    const body = await parseBody(request, acknowledgeAlertsSchema);
    if (body.response) return body.response;

    const acknowledged = await acknowledgeAlerts(user.id, body.data);
    return NextResponse.json({ acknowledged });
});
