import { NextResponse } from 'next/server';
import { apiHandler, jsonError, parseBody } from '@/lib/api';
import { listGlobalStorageRules, saveGlobalStorageRules, StorageRuleError } from '@/lib/db';
import { requireRole } from '@/lib/session';
import { globalStorageRulesSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export const GET = apiHandler(async () => {
    return NextResponse.json(await listGlobalStorageRules());
});

/** The whole list: a rule left out is deleted, except a default one, which is refused. */
export const PUT = apiHandler(async (request: Request) => {
    await requireRole('admin');
    const { data, response } = await parseBody(request, globalStorageRulesSchema);
    if (response) return response;
    try {
        return NextResponse.json(await saveGlobalStorageRules(data.rules));
    } catch (error) {
        if (error instanceof StorageRuleError) return jsonError(400, error.message);
        throw error;
    }
});
