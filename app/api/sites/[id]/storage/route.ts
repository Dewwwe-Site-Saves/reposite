import { NextResponse } from 'next/server';
import { apiHandler, jsonError, parseBody } from '@/lib/api';
import { getSite, getSiteStorage, saveSiteStorage, StorageRuleError } from '@/lib/db';
import { requireRole } from '@/lib/session';
import { parseId, siteStorageSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

export const GET = apiHandler(async (_request: Request, { params }: Params) => {
    const id = parseId((await params).id);
    const site = id ? await getSite(id) : null;
    if (!site) return jsonError(404, 'Site not found');
    return NextResponse.json(await getSiteStorage(site.id));
});

/** The site's own rules, sent whole, and the global rules switched off for it. */
export const PUT = apiHandler(async (request: Request, { params }: Params) => {
    await requireRole('admin');
    const id = parseId((await params).id);
    const site = id ? await getSite(id) : null;
    if (!site) return jsonError(404, 'Site not found');

    const { data, response } = await parseBody(request, siteStorageSchema);
    if (response) return response;
    try {
        return NextResponse.json(await saveSiteStorage(site.id, data.rules, data.disabledRuleIds));
    } catch (error) {
        if (error instanceof StorageRuleError) return jsonError(400, error.message);
        throw error;
    }
});
