import path from 'node:path';
import { matchLocalCopy } from './engine/storage';
import { filesDir } from './paths';
import { prisma } from './prisma';

export interface PatternPreview {
    files: number;
    bytes: number;
    /** The sites where the pattern matches something, largest first. */
    sites: { siteId: number; domain: string; files: number; bytes: number }[];
}

/** What a pattern matches today in the local copy of every site, or of one, for the forms that add or edit a rule. Read-only. `signal` is the request's: the walks stop when the browser gave up on the answer. */
export async function previewPattern(
    pattern: string,
    signal: AbortSignal,
    siteId?: number,
): Promise<PatternPreview> {
    const sites = await prisma.site.findMany({
        where: siteId === undefined ? {} : { id: siteId },
        select: { id: true, domain: true, repo: true, webRootPath: true },
    });
    const matches = await Promise.all(
        sites.map(async (site) => ({
            siteId: site.id,
            domain: site.domain,
            ...(await matchLocalCopy(
                path.join(/*turbopackIgnore: true*/ filesDir(), site.repo),
                site.webRootPath,
                pattern,
                signal,
            )),
        })),
    );
    const hits = matches.filter((match) => match.files > 0).sort((a, b) => b.bytes - a.bytes);
    return {
        files: hits.reduce((total, hit) => total + hit.files, 0),
        bytes: hits.reduce((total, hit) => total + hit.bytes, 0),
        sites: hits,
    };
}
