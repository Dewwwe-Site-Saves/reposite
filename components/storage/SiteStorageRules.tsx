'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { FormError } from '@/components/settings/FormError';
import { UnsavedBar } from '@/components/settings/UnsavedBar';
import { ActionToggle, actionLabel } from '@/components/storage/ActionToggle';
import { PatternPreviewLine } from '@/components/storage/PatternPreviewLine';
import { PatternWarning } from '@/components/storage/PatternWarning';
import { RuleRow, toFormRule, type FormRule } from '@/components/storage/RuleRow';
import { describeRuleError, toRuleInput } from '@/components/storage/ruleForm';
import { usePatternPreview } from '@/components/storage/usePatternPreview';
import type { StorageActionId } from '@/lib/constants';
import type { SiteGlobalRuleView, SiteStorageView, StorageRuleView } from '@/lib/db';

interface SiteRulesForm {
    rules: FormRule[];
    /** Global rules switched off for this site, sorted so that two equal sets compare equal. */
    disabled: number[];
}

function toForm(rules: StorageRuleView[], globalRules: SiteGlobalRuleView[]): SiteRulesForm {
    return {
        rules: rules.map(toFormRule),
        disabled: globalRules
            .filter((rule) => !rule.appliesHere)
            .map((rule) => rule.id)
            .sort((a, b) => a - b),
    };
}

/**
 * The rules of one site: its own, then the rules for every site with a switch each. One save for both through the bar at the bottom of the screen.
 */
export function SiteStorageRules({
    siteId,
    domain,
    rules,
    globalRules,
}: {
    siteId: number;
    domain: string;
    rules: StorageRuleView[];
    globalRules: SiteGlobalRuleView[];
}) {
    const router = useRouter();
    const [persisted, setPersisted] = useState(() => toForm(rules, globalRules));
    const [form, setForm] = useState(persisted);
    const [open, setOpen] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const dirty = JSON.stringify(form) !== JSON.stringify(persisted);
    const stored = new Map(persisted.rules.map((rule) => [rule.key, JSON.stringify(rule)]));

    // The server sends the rules again at every refresh of the page, and "Exclude…" on a large file adds one from outside this form. The save sends the list whole, so a rule the form never heard of would be deleted by it. Without unsaved edits the form follows the server; with some, it only takes in the rules it lacks.
    const [received, setReceived] = useState({ rules, globalRules });
    if (received.rules !== rules || received.globalRules !== globalRules) {
        setReceived({ rules, globalRules });
        const next = toForm(rules, globalRules);
        if (!dirty) {
            setPersisted(next);
            setForm(next);
        } else {
            const added = next.rules.filter((rule) => !stored.has(rule.key));
            if (added.length > 0) {
                setPersisted((current) => ({ ...current, rules: [...current.rules, ...added] }));
                setForm((current) => ({ ...current, rules: [...current.rules, ...added] }));
            }
        }
    }

    function changeRule(next: FormRule) {
        setForm((current) => ({
            ...current,
            rules: current.rules.map((rule) => (rule.key === next.key ? next : rule)),
        }));
    }

    function switchGlobal(ruleId: number, applies: boolean) {
        setForm((current) => ({
            ...current,
            disabled: applies
                ? current.disabled.filter((id) => id !== ruleId)
                : [...current.disabled, ruleId].sort((a, b) => a - b),
        }));
    }

    async function submit(event: React.FormEvent) {
        event.preventDefault();
        setError(null);
        setSaving(true);
        try {
            const res = await fetch(`/api/sites/${siteId}/storage`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    rules: form.rules.map(toRuleInput),
                    disabledRuleIds: form.disabled,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(describeRuleError(data.error || 'Could not save the rules', form.rules));
                return;
            }
            const saved = data as SiteStorageView;
            const next = toForm(saved.rules, saved.globalRules);
            setPersisted(next);
            setForm(next);
            setOpen(null);
            router.refresh();
        } catch {
            setError('Could not save the rules');
        } finally {
            setSaving(false);
        }
    }

    return (
        <form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
            {error && <FormError message={error} />}

            <section className="flex flex-col gap-3 rounded-surface bg-card p-5">
                <div>
                    <h2 className="text-sm font-semibold">Rules for this site only</h2>
                    <p className="text-sm text-muted-foreground">
                        Apply to {domain} on top of the rules in Settings → Storage.
                    </p>
                </div>
                {form.rules.length > 0 && (
                    <div className="divide-y divide-border overflow-hidden rounded-md border border-border">
                        {form.rules.map((rule) => (
                            <RuleRow
                                key={rule.key}
                                rule={rule}
                                open={open === rule.key}
                                touched={stored.get(rule.key) !== JSON.stringify(rule)}
                                categories={null}
                                siteId={siteId}
                                onToggleOpen={() =>
                                    setOpen((current) => (current === rule.key ? null : rule.key))
                                }
                                onChange={changeRule}
                                onRemove={() => {
                                    setForm((current) => ({
                                        ...current,
                                        rules: current.rules.filter((r) => r.key !== rule.key),
                                    }));
                                    setOpen(null);
                                }}
                            />
                        ))}
                    </div>
                )}
                <AddSiteRule
                    siteId={siteId}
                    onAdd={(rule) =>
                        setForm((current) => ({ ...current, rules: [...current.rules, rule] }))
                    }
                />
            </section>

            <section className="flex flex-col gap-3 rounded-surface bg-card p-5">
                <div>
                    <h2 className="text-sm font-semibold">Rules from Settings</h2>
                    <p className="text-sm text-muted-foreground">
                        Switch one off for this site only. The other sites are not affected.
                    </p>
                </div>
                <div className="divide-y divide-border overflow-hidden rounded-md border border-border">
                    {globalRules.map((rule) => {
                        const applies = !form.disabled.includes(rule.id);
                        const changed = applies !== !persisted.disabled.includes(rule.id);
                        return (
                            <div
                                key={rule.id}
                                className={`flex items-center gap-3 px-3.5 py-2.5 ${changed ? 'shadow-[inset_3px_0_0_var(--warning)]' : ''}`}
                            >
                                <Switch
                                    checked={rule.enabled && applies}
                                    disabled={!rule.enabled}
                                    onCheckedChange={(checked) => switchGlobal(rule.id, checked)}
                                    aria-label={`Apply ${rule.pattern} to ${domain}`}
                                />
                                <div
                                    className={`min-w-0 flex-1 ${rule.enabled && applies ? '' : 'opacity-50'}`}
                                >
                                    <p
                                        className={`font-mono text-[13px] break-all ${rule.enabled && applies ? '' : 'line-through'}`}
                                    >
                                        {rule.pattern}
                                    </p>
                                    {rule.description && (
                                        <p className="text-xs text-muted-foreground">
                                            {rule.description}
                                        </p>
                                    )}
                                </div>
                                {!rule.enabled ? (
                                    <Badge variant="outline">Off for every site</Badge>
                                ) : applies ? (
                                    <span className="shrink-0 text-xs text-muted-foreground">
                                        {actionLabel(rule.action)}
                                    </span>
                                ) : (
                                    <Badge variant="warning">Off for this site</Badge>
                                )}
                            </div>
                        );
                    })}
                    {globalRules.length === 0 && (
                        <p className="px-3.5 py-2.5 text-sm text-muted-foreground">
                            No rule in Settings → Storage.
                        </p>
                    )}
                </div>
            </section>

            {dirty && (
                <UnsavedBar
                    onDiscard={() => {
                        setForm(persisted);
                        setOpen(null);
                        setError(null);
                    }}
                    saving={saving}
                />
            )}
        </form>
    );
}

function AddSiteRule({ siteId, onAdd }: { siteId: number; onAdd: (rule: FormRule) => void }) {
    const [pattern, setPattern] = useState('');
    const [description, setDescription] = useState('');
    const [action, setAction] = useState<StorageActionId>('exclude');
    const preview = usePatternPreview(pattern, siteId);
    const added = useRef(0);
    const valid = preview.status === 'done';

    function add() {
        if (!valid) return;
        added.current += 1;
        onAdd({
            key: `new-${added.current}`,
            pattern: pattern.trim(),
            action,
            description: description.trim(),
            category: '',
            enabled: true,
            default: null,
        });
        setPattern('');
        setDescription('');
    }

    function onKeyDown(event: React.KeyboardEvent) {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        add();
    }

    return (
        <div className="flex flex-col gap-2.5 rounded-md bg-background/60 p-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                    <Label htmlFor={`site-${siteId}-new-pattern`}>Path</Label>
                    <Input
                        id={`site-${siteId}-new-pattern`}
                        value={pattern}
                        onChange={(event) => setPattern(event.target.value)}
                        onKeyDown={onKeyDown}
                        placeholder="wp-content/uploads/2019/"
                        className="font-mono"
                        spellCheck={false}
                        autoComplete="off"
                    />
                </div>
                <div className="space-y-1.5">
                    <Label htmlFor={`site-${siteId}-new-description`}>Description</Label>
                    <Input
                        id={`site-${siteId}-new-description`}
                        value={description}
                        onChange={(event) => setDescription(event.target.value)}
                        onKeyDown={onKeyDown}
                        placeholder="Why this path is left out"
                    />
                </div>
            </div>
            <PatternPreviewLine state={preview} />
            <PatternWarning pattern={pattern} action={action} />
            <div className="flex flex-wrap items-center justify-between gap-3">
                <ActionToggle value={action} onChange={setAction} long />
                <Button type="button" variant="outline" size="sm" onClick={add} disabled={!valid}>
                    Add rule
                </Button>
            </div>
        </div>
    );
}
