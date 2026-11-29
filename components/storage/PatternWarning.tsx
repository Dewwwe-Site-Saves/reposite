'use client';

import { contentCoveredBy } from '@/lib/engine/patterns';
import type { StorageActionId } from '@/lib/constants';

/** Under a path field: the site's own content this pattern would take in, if any. Never blocks. */
export function PatternWarning({ pattern, action }: { pattern: string; action: StorageActionId }) {
    const covered = contentCoveredBy(pattern);
    if (!covered) return null;
    const consequence =
        action === 'exclude'
            ? 'those files would not be backed up at all'
            : 'those files would only exist on the Reposite server, without history';
    return (
        <p className="text-xs text-warning">
            This path takes in {covered}, which is the site&apos;s own content: {consequence}. Make
            sure that is what you want.
        </p>
    );
}
