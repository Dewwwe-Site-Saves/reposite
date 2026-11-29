import { NextResponse } from 'next/server';
import { apiHandler, jsonError, parseBody } from '@/lib/api';
import { addStorageRule, getSite, StorageRuleError } from '@/lib/db';
import { requireRole } from '@/lib/session';
import { excludeFileSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

/** "Exclude…" on a large file: adds one rule to its site, or to every site. It applies from the next backup. */
export const POST = apiHandler(async (request: Request) => {
    await requireRole('admin');
    const { data, response } = await parseBody(request, excludeFileSchema);
    if (response) return response;
    const site = await getSite(data.siteId);
    if (!site) return jsonError(404, 'Site not found');
    try {
        await addStorageRule(data.scope === 'site' ? site.id : null, {
            pattern: data.pattern,
            action: data.action,
            description: `Added from Large files (${site.domain})`,
        });
    } catch (error) {
        if (error instanceof StorageRuleError) return jsonError(409, error.message);
        throw error;
    }
    return NextResponse.json({ ok: true }, { status: 201 });
});
