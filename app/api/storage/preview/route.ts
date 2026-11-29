import { NextResponse } from 'next/server';
import { apiHandler, validationError } from '@/lib/api';
import { previewPattern } from '@/lib/storage-preview';
import { storagePatternSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

/** `?pattern=`: what it matches in the local copy of every site today. */
export const GET = apiHandler(async (request: Request) => {
    const parsed = storagePatternSchema.safeParse(
        new URL(request.url).searchParams.get('pattern') ?? '',
    );
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await previewPattern(parsed.data));
});
