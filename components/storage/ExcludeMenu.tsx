'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { ActionToggle } from '@/components/storage/ActionToggle';
import { PatternWarning } from '@/components/storage/PatternWarning';
import type { StorageActionId } from '@/lib/constants';
import { patternsForFile } from '@/lib/engine/patterns';

/** A file a rule can be made from: its site, and its path from the web root. */
export interface ExcludeTarget {
    siteId: number;
    domain: string;
    path: string;
}

/**
 * "Exclude…" on a large file: what (the file or its folder), the action, where (its site or every site), then one rule added at once. It applies from the next backup, so the file stays listed until then: the table shows the waiting rule in place of this button once the page has the rule.
 */
export function ExcludeMenu({ target }: { target: ExcludeTarget }) {
    const router = useRouter();
    const patterns = patternsForFile(target.path);
    /** Where the panel sits on screen while open. Fixed rather than absolute: the table scrolls sideways inside a box that would clip it, and a fixed element escapes that box. */
    const [position, setPosition] = useState<{ top: number; right: number } | null>(null);
    const open = position !== null;
    const [what, setWhat] = useState<'file' | 'folder'>('file');
    const [action, setAction] = useState<StorageActionId>('exclude');
    const [scope, setScope] = useState<'site' | 'global'>('site');
    const [state, setState] = useState<
        | { status: 'idle' }
        | { status: 'saving' }
        | { status: 'done' }
        | { status: 'error'; message: string }
    >({ status: 'idle' });
    const anchor = useRef<HTMLDivElement>(null);
    const panel = useRef<HTMLDivElement>(null);

    function toggle() {
        const rect = anchor.current?.getBoundingClientRect();
        setPosition((current) =>
            current || !rect
                ? null
                : { top: rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right) },
        );
    }

    function close() {
        setPosition(null);
    }
    const pattern = what === 'folder' && patterns.folder ? patterns.folder : patterns.file;
    const name = `exclude-${target.siteId}-${target.path}`;

    useEffect(() => {
        if (!open) return;
        const onPointer = (event: MouseEvent) => {
            const target = event.target as Node;
            if (!panel.current?.contains(target) && !anchor.current?.contains(target)) close();
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') close();
        };
        // The panel is fixed on screen: it would drift away from its row on scroll.
        const onScroll = (event: Event) => {
            if (!panel.current?.contains(event.target as Node)) close();
        };
        document.addEventListener('mousedown', onPointer);
        document.addEventListener('keydown', onKey);
        window.addEventListener('scroll', onScroll, true);
        return () => {
            document.removeEventListener('mousedown', onPointer);
            document.removeEventListener('keydown', onKey);
            window.removeEventListener('scroll', onScroll, true);
        };
    }, [open]);

    async function submit() {
        setState({ status: 'saving' });
        try {
            const res = await fetch('/api/storage/exclude', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ siteId: target.siteId, pattern, action, scope }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setState({ status: 'error', message: data.error || 'Could not add the rule' });
                return;
            }
            setState({ status: 'done' });
            close();
            router.refresh();
        } catch {
            setState({ status: 'error', message: 'Could not add the rule' });
        }
    }

    if (state.status === 'done') {
        return (
            <span className="text-xs whitespace-nowrap text-success">
                Rule added, from the next backup
            </span>
        );
    }

    return (
        <div ref={anchor}>
            <Button type="button" variant="outline" size="sm" onClick={toggle} aria-expanded={open}>
                Exclude…
            </Button>
            {position && (
                <div
                    ref={panel}
                    style={{ top: position.top, right: position.right }}
                    // Rendered inside a table cell, which does not wrap: the panel must.
                    className="fixed z-50 flex w-[24rem] max-w-[calc(100vw-1rem)] flex-col gap-3 rounded-md border border-border bg-popover p-3.5 text-left text-sm whitespace-normal shadow-lg shadow-black/50"
                >
                    <fieldset className="flex flex-col gap-1.5">
                        <legend className="mb-1 text-[11px] tracking-[0.08em] text-muted-foreground uppercase">
                            What
                        </legend>
                        <label className="flex items-baseline gap-2">
                            <input
                                type="radio"
                                name={`${name}-what`}
                                checked={what === 'file'}
                                onChange={() => setWhat('file')}
                            />
                            <span className="min-w-0">
                                {patterns.fileAnyDepth
                                    ? 'Files with this name, in any folder'
                                    : 'This file'}
                            </span>
                        </label>
                        {patterns.folder && (
                            <label className="flex items-baseline gap-2">
                                <input
                                    type="radio"
                                    name={`${name}-what`}
                                    checked={what === 'folder'}
                                    onChange={() => setWhat('folder')}
                                />
                                <span className="min-w-0">
                                    Its folder{' '}
                                    <span className="font-mono text-xs break-all">
                                        {patterns.folder}
                                    </span>
                                </span>
                            </label>
                        )}
                    </fieldset>
                    <fieldset className="flex flex-col gap-1.5">
                        <legend className="mb-1 text-[11px] tracking-[0.08em] text-muted-foreground uppercase">
                            Action
                        </legend>
                        <ActionToggle value={action} onChange={setAction} long />
                        <p className="text-xs text-muted-foreground">
                            {action === 'exclude'
                                ? 'Not in the backup at all. Frees the local copy and speeds up runs.'
                                : 'Kept in the local copy only, latest version. Files over 100 MB are already handled this way.'}
                        </p>
                    </fieldset>
                    <fieldset className="flex flex-col gap-1.5">
                        <legend className="mb-1 text-[11px] tracking-[0.08em] text-muted-foreground uppercase">
                            Where
                        </legend>
                        <label className="flex items-baseline gap-2">
                            <input
                                type="radio"
                                name={`${name}-scope`}
                                checked={scope === 'site'}
                                onChange={() => setScope('site')}
                            />
                            {target.domain} only
                        </label>
                        <label className="flex items-baseline gap-2">
                            <input
                                type="radio"
                                name={`${name}-scope`}
                                checked={scope === 'global'}
                                onChange={() => setScope('global')}
                            />
                            Every site
                        </label>
                    </fieldset>
                    <p className="font-mono text-xs break-all text-muted-foreground">{pattern}</p>
                    <PatternWarning pattern={pattern} action={action} />
                    {state.status === 'error' && (
                        <p className="text-xs text-destructive">{state.message}</p>
                    )}
                    <div className="flex justify-end gap-2">
                        <Button type="button" variant="ghost" size="sm" onClick={close}>
                            Cancel
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            onClick={submit}
                            disabled={state.status === 'saving'}
                        >
                            {state.status === 'saving' ? 'Adding…' : 'Add rule'}
                        </Button>
                    </div>
                </div>
            )}
        </div>
    );
}
