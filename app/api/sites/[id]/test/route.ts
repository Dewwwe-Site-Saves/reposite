import { NextResponse } from 'next/server';
import { apiHandler, jsonError, parseBody } from '@/lib/api';
import { runConnectionTest } from '@/lib/connection-test';
import { getSiteConfig } from '@/lib/db';
import { requireRole } from '@/lib/session';
import { connectionTestSchema, parseId } from '@/lib/validation';

/** Connection test from the edit form: the fields being edited, with the stored password when the field is left empty, whatever server they name. Saving the form keeps the password the same way, so the test answers for what a save would store. */
export const POST = apiHandler(
    async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
        await requireRole('admin');
        const id = parseId((await params).id);
        const site = id ? await getSiteConfig(id) : null;
        if (!site) return jsonError(404, 'Site not found');

        const { data, response } = await parseBody(request, connectionTestSchema);
        if (response) return response;

        const password = data.password || site.password;
        return NextResponse.json(await runConnectionTest({ ...data, password }));
    },
);
