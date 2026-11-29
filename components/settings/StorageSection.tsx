'use client';

import { useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { HugeiconsIcon } from '@hugeicons/react';
import { Add01Icon, HardDriveIcon, LockIcon, Search01Icon } from '@hugeicons/core-free-icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormError } from '@/components/settings/FormError';
import { SettingsSection } from '@/components/settings/SettingsSection';
import { UnsavedBar } from '@/components/settings/UnsavedBar';
import { ActionToggle } from '@/components/storage/ActionToggle';
import { PatternPreviewLine, PatternPreviewSites } from '@/components/storage/PatternPreviewLine';
import { RuleRow, resetToDefault, toFormRule, type FormRule } from '@/components/storage/RuleRow';
import { PatternWarning } from '@/components/storage/PatternWarning';
import { StorageHelp } from '@/components/storage/StorageHelp';
import { usePatternPreview } from '@/components/storage/usePatternPreview';
import type { StorageActionId } from '@/lib/constants';
import type { StorageRuleView } from '@/lib/db';

/** Where a rule without a category is listed. */
const OTHER = 'Other';

/** The rules as the API takes them: texts left empty become null. */
function toInput(rule: FormRule) {
    return {
        ...(rule.id !== undefined && { id: rule.id }),
        pattern: rule.pattern,
        action: rule.action,
        description: rule.description.trim() || null,
        category: rule.category.trim() || null,
        enabled: rule.enabled,
    };
}

/** `rules.3.pattern: Write the path…` → `wp-content/x: Write the path…`, naming the rule rather than its index. */
function describeError(message: string, rules: FormRule[]): string {
    const match = /^rules\.(\d+)\.\w+: (.*)$/.exec(message);
    if (!match) return message;
    const rule = rules[Number(match[1])];
    return `${rule?.pattern || 'A new rule'}: ${match[2]}`;
}

export function StorageSection({ rules }: { rules: StorageRuleView[] }) {
    const router = useRouter();
    const [persisted, setPersisted] = useState(() => rules.map(toFormRule));
    const [form, setForm] = useState(persisted);
    /** The rule shown with its fields, and the group it sat in when opened: typing a category does not move it under the cursor. */
    const [open, setOpenState] = useState<{ key: string; group: string } | null>(null);
    const [query, setQuery] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const stored = useMemo(
        () => new Map(persisted.map((rule) => [rule.key, JSON.stringify(rule)])),
        [persisted],
    );
    const dirty = JSON.stringify(form) !== JSON.stringify(persisted);

    /** Every category in use, in the order the rules first use them, "Other" last. */
    const categories = useMemo(() => {
        const names = new Set(
            form.map((rule) =>
                open?.key === rule.key ? open.group : rule.category.trim() || OTHER,
            ),
        );
        names.delete(OTHER);
        return [...names];
    }, [form, open]);

    const groups = useMemo(() => {
        const needle = query.trim().toLowerCase();
        const visible = form.filter(
            (rule) =>
                !needle ||
                [rule.pattern, rule.description, rule.category || OTHER].some((text) =>
                    text.toLowerCase().includes(needle),
                ),
        );
        return [...categories, OTHER]
            .map((name) => ({
                name,
                rules: visible.filter(
                    (rule) =>
                        (open?.key === rule.key ? open.group : rule.category.trim() || OTHER) ===
                        name,
                ),
            }))
            .filter((group) => group.rules.length > 0);
    }, [form, categories, query, open]);

    function toggleOpen(rule: FormRule) {
        setOpenState((current) =>
            current?.key === rule.key
                ? null
                : { key: rule.key, group: rule.category.trim() || OTHER },
        );
    }

    function change(next: FormRule) {
        setForm((rules) => rules.map((rule) => (rule.key === next.key ? next : rule)));
    }

    function remove(key: string) {
        setForm((rules) => rules.filter((rule) => rule.key !== key));
        setOpenState(null);
    }

    function restoreDefaults() {
        setForm((rules) => rules.map(resetToDefault));
    }

    async function submit(event: React.FormEvent) {
        event.preventDefault();
        setError(null);
        setSaving(true);
        try {
            const res = await fetch('/api/storage/rules', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ rules: form.map(toInput) }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(describeError(data.error || 'Could not save the rules', form));
                return;
            }
            const next = (data as StorageRuleView[]).map(toFormRule);
            setPersisted(next);
            setForm(next);
            setOpenState(null);
            router.refresh();
        } catch {
            setError('Could not save the rules');
        } finally {
            setSaving(false);
        }
    }

    return (
        <form onSubmit={submit} className="flex flex-col gap-4">
            {error && <FormError message={error} />}

            <SettingsSection
                icon={HardDriveIcon}
                title="Storage"
                description="What the backups leave out, on every site. A site can switch a rule off or add its own from its Storage tab."
                badge={
                    <Button type="button" variant="outline" size="sm" onClick={restoreDefaults}>
                        Restore defaults
                    </Button>
                }
            >
                <div className="relative">
                    <HugeiconsIcon
                        icon={Search01Icon}
                        size={16}
                        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder="Filter rules by path, description or category"
                        aria-label="Filter rules"
                        size="lg"
                        className="pl-9"
                    />
                </div>

                <RuleGroup name="Always on">
                    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 bg-warning/10 px-3.5 py-2.5 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
                        <HugeiconsIcon icon={LockIcon} size={16} className="w-7 text-warning" />
                        <div className="min-w-0">
                            <p className="text-sm">Any file over 100 MB</p>
                            <p className="text-sm text-muted-foreground">
                                GitHub refuses them: they stay in the local copy only, latest
                                version. Listed in Large files, where one can be excluded.
                            </p>
                        </div>
                        <span className="col-start-2 text-xs text-warning sm:col-start-auto">
                            Don&apos;t push to GitHub
                        </span>
                    </div>
                </RuleGroup>

                {groups.map((group) => (
                    <RuleGroup key={group.name} name={group.name} count={group.rules.length}>
                        {group.rules.map((rule) => (
                            <RuleRow
                                key={rule.key}
                                rule={rule}
                                open={open?.key === rule.key}
                                touched={stored.get(rule.key) !== JSON.stringify(rule)}
                                categories={categories}
                                onToggleOpen={() => toggleOpen(rule)}
                                onChange={change}
                                onRemove={() => remove(rule.key)}
                            />
                        ))}
                    </RuleGroup>
                ))}
                {groups.length === 0 && (
                    <p className="text-sm text-muted-foreground">
                        {query ? 'No rule matches this filter.' : 'No rule yet: add one below.'}
                    </p>
                )}
            </SettingsSection>

            <AddRuleCard
                categories={categories}
                onAdd={(rule) => setForm((rules) => [...rules, rule])}
            />

            {dirty && (
                <UnsavedBar
                    onDiscard={() => {
                        setForm(persisted);
                        setOpenState(null);
                        setError(null);
                    }}
                    saving={saving}
                />
            )}
        </form>
    );
}

function RuleGroup({
    name,
    count,
    children,
}: {
    name: string;
    count?: number;
    children: React.ReactNode;
}) {
    return (
        <div className="flex flex-col gap-2">
            <p className="flex items-center gap-2 text-[11px] tracking-[0.08em] text-muted-foreground uppercase">
                {name}
                {count !== undefined && (
                    <span className="rounded-full bg-popover px-1.5 tracking-normal tabular-nums">
                        {count}
                    </span>
                )}
            </p>
            <div className="divide-y divide-border overflow-hidden rounded-md border border-border">
                {children}
            </div>
        </div>
    );
}

function AddRuleCard({
    categories,
    onAdd,
}: {
    categories: string[];
    onAdd: (rule: FormRule) => void;
}) {
    const [pattern, setPattern] = useState('');
    const [description, setDescription] = useState('');
    const [category, setCategory] = useState('');
    const [action, setAction] = useState<StorageActionId>('exclude');
    const preview = usePatternPreview(pattern);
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
            category: category.trim(),
            enabled: true,
            default: null,
        });
        setPattern('');
        setDescription('');
    }

    /** Enter adds the rule rather than submitting the whole section. */
    function onKeyDown(event: React.KeyboardEvent) {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        add();
    }

    return (
        <SettingsSection
            icon={Add01Icon}
            title="Add a rule"
            description="The rule joins the list above and applies from the next backup, once the changes are saved."
        >
            <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
                <div className="space-y-1.5">
                    <Label htmlFor="new-rule-pattern">Path</Label>
                    <Input
                        id="new-rule-pattern"
                        size="lg"
                        value={pattern}
                        onChange={(event) => setPattern(event.target.value)}
                        onKeyDown={onKeyDown}
                        placeholder="wp-content/uploads/wc-logs/"
                        className="font-mono"
                        spellCheck={false}
                        autoComplete="off"
                    />
                </div>
                <div className="space-y-1.5">
                    <Label htmlFor="new-rule-description">Description</Label>
                    <Input
                        id="new-rule-description"
                        size="lg"
                        value={description}
                        onChange={(event) => setDescription(event.target.value)}
                        onKeyDown={onKeyDown}
                        placeholder="WooCommerce logs"
                    />
                </div>
                <div className="space-y-1.5">
                    <Label htmlFor="new-rule-category">Category</Label>
                    <Input
                        id="new-rule-category"
                        size="lg"
                        value={category}
                        onChange={(event) => setCategory(event.target.value)}
                        onKeyDown={onKeyDown}
                        list="new-rule-categories"
                        placeholder="Other"
                    />
                    <datalist id="new-rule-categories">
                        {categories.map((name) => (
                            <option key={name} value={name} />
                        ))}
                    </datalist>
                </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
                <ActionToggle value={action} onChange={setAction} long />
                <Button type="button" variant="outline" onClick={add} disabled={!valid}>
                    Add to the list
                </Button>
            </div>
            <PatternPreviewLine state={preview} />
            <PatternWarning pattern={pattern} action={action} />
            <PatternPreviewSites state={preview} />

            <StorageHelp />
        </SettingsSection>
    );
}
