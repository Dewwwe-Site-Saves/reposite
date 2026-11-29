import { NextResponse } from 'next/server';
import { apiHandler, jsonError, validationError } from '@/lib/api';
import { previewPattern } from '@/lib/storage-preview';
import { parseId, storagePatternSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

/** `?pattern=`: what it matches in the local copy of every site today, or of one with `&siteId=`. */
export const GET = apiHandler(async (request: Request) => {
    const params = new URL(request.url).searchParams;
    const parsed = storagePatternSchema.safeParse(params.get('pattern') ?? '');
    if (!parsed.success) return validationError(parsed.error);
    const siteParam = params.get('siteId');
    const siteId = siteParam === null ? undefined : parseId(siteParam);
    if (siteId === null) return jsonError(400, 'siteId: Invalid id');
    return NextResponse.json(await previewPattern(parsed.data, request.signal, siteId));
});
