/** What the two actions do and how a path is written, under the form that adds a rule. */
export function StorageHelp() {
    return (
        <div className="grid grid-cols-1 gap-3 text-sm text-muted-foreground lg:grid-cols-3">
            <div className="flex flex-col gap-1.5 rounded-md bg-background p-3.5">
                <p className="font-medium text-foreground">How a backup uses these rules</p>
                <p>
                    A backup copies the site&apos;s files to the Reposite server, then commits that
                    copy to GitHub. A rule takes some paths out of one of those two steps.
                </p>
                <p>
                    Use it for what the site can rebuild by itself (caches, logs, archives made by
                    other backup plugins) or for files too heavy for a repository. Never for content
                    you would want back after a crash.
                </p>
            </div>
            <div className="flex flex-col gap-1.5 rounded-md bg-background p-3.5">
                <p className="font-medium text-foreground">Don&apos;t download</p>
                <p>
                    The path is skipped when the site is scanned: not on the Reposite server, not on
                    GitHub, not in any snapshot. Backups run faster.
                </p>
                <p>A security scan of the live site still looks there.</p>
            </div>
            <div className="flex flex-col gap-1.5 rounded-md bg-background p-3.5">
                <p className="font-medium text-foreground">Don&apos;t push to GitHub</p>
                <p>Downloaded to the Reposite server, left out of the GitHub repository.</p>
                <p>
                    Only the latest version is kept, with no history: back up that server if these
                    files matter.
                </p>
            </div>
            <div className="flex flex-col gap-1.5 rounded-md bg-background p-3.5 lg:col-span-3">
                <p className="font-medium text-foreground">Writing a path</p>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
                    <dt className="font-mono text-xs text-foreground">wp-content/cache/</dt>
                    <dd>a folder, from the site&apos;s root (ends with /)</dd>
                    <dt className="font-mono text-xs text-foreground">wp-content/debug.log</dt>
                    <dd>one file, from the site&apos;s root</dd>
                    <dt className="font-mono text-xs text-foreground">error_log</dt>
                    <dd>no /: that name in any folder</dd>
                    <dt className="font-mono text-xs text-foreground">
                        wp-content/uploads/backwpup-*/
                    </dt>
                    <dd>* stands for any characters within one folder or file name</dd>
                </dl>
            </div>
        </div>
    );
}
