'use client';

import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ActionToggle } from '@/components/storage/ActionToggle';
import { PatternPreviewLine } from '@/components/storage/PatternPreviewLine';
import { PatternWarning } from '@/components/storage/PatternWarning';
import { usePatternPreview } from '@/components/storage/usePatternPreview';
import type { StorageActionId } from '@/lib/constants';
import { contentCoveredBy } from '@/lib/engine/patterns';
import type { StorageRuleDefault, StorageRuleView } from '@/lib/db';

/** A rule as the form edits it: texts as typed, a key that survives until the rule is saved. */
export interface FormRule {
    key: string;
    id?: number;
    pattern: string;
    action: StorageActionId;
    description: string;
    category: string;
    enabled: boolean;
    default: StorageRuleDefault | null;
}

export function toFormRule(rule: StorageRuleView): FormRule {
    return {
        key: `rule-${rule.id}`,
        id: rule.id,
        pattern: rule.pattern,
        action: rule.action,
        description: rule.description ?? '',
        category: rule.category ?? '',
        enabled: rule.enabled,
        default: rule.default,
    };
}

/** A default rule whose values no longer are the shipped ones. */
export function isModified(rule: FormRule): boolean {
    const seed = rule.default;
    if (!seed) return false;
    return (
        rule.pattern !== seed.pattern ||
        rule.action !== seed.action ||
        rule.description !== seed.description ||
        rule.category !== seed.category
    );
}

export function resetToDefault(rule: FormRule): FormRule {
    const seed = rule.default;
    return seed ? { ...rule, ...seed, enabled: true } : rule;
}

/**
 * One rule: switch, path and description, its badges and action. Clicking the path opens the fields below it; nothing is saved from here, the section's bar saves every change at once.
 */
export function RuleRow({
    rule,
    open,
    touched,
    categories,
    siteId,
    onToggleOpen,
    onChange,
    onRemove,
}: {
    rule: FormRule;
    open: boolean;
    /** Differs from what is stored: marked until saved. */
    touched: boolean;
    /** The categories to suggest, or null where rules have none (a site's own). */
    categories: string[] | null;
    /** The site the preview looks at, every site when omitted. */
    siteId?: number;
    onToggleOpen: () => void;
    onChange: (rule: FormRule) => void;
    onRemove: () => void;
}) {
    const update = <K extends keyof FormRule>(field: K, value: FormRule[K]) =>
        onChange({ ...rule, [field]: value });
    const modified = isModified(rule);

    return (
        <div className={touched ? 'shadow-[inset_3px_0_0_var(--warning)]' : undefined}>
            <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-3.5 py-2.5 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
                <Switch
                    checked={rule.enabled}
                    onCheckedChange={(checked) => update('enabled', checked)}
                    aria-label={rule.enabled ? 'Switch the rule off' : 'Switch the rule on'}
                />
                <button
                    type="button"
                    onClick={onToggleOpen}
                    aria-expanded={open}
                    className={`group min-w-0 text-left ${rule.enabled ? '' : 'opacity-50'}`}
                >
                    <span
                        className={`block font-mono text-[13px] break-all group-hover:text-primary ${rule.enabled ? '' : 'line-through'}`}
                    >
                        {rule.pattern || 'New rule'}
                    </span>
                    {rule.description && (
                        <span className="block text-sm text-muted-foreground">
                            {rule.description}
                        </span>
                    )}
                </button>
                <div className="col-start-2 flex flex-wrap items-center gap-2 sm:col-start-auto sm:justify-end">
                    {rule.id === undefined && <Badge variant="success">New</Badge>}
                    {rule.default && !modified && (
                        <Badge variant="outline" className="border-primary/30 text-primary">
                            Default
                        </Badge>
                    )}
                    {modified && <Badge variant="warning">Modified</Badge>}
                    {contentCoveredBy(rule.pattern) && (
                        <Badge
                            variant="destructive"
                            title={`Takes in ${contentCoveredBy(rule.pattern)}`}
                        >
                            Site content
                        </Badge>
                    )}
                    <ActionToggle
                        value={rule.action}
                        onChange={(action) => update('action', action)}
                    />
                </div>
            </div>

            {open && (
                <RuleEditor
                    rule={rule}
                    categories={categories}
                    siteId={siteId}
                    modified={modified}
                    onUpdate={update}
                    onReset={() => onChange(resetToDefault(rule))}
                    onRemove={onRemove}
                    onClose={onToggleOpen}
                />
            )}
        </div>
    );
}

function RuleEditor({
    rule,
    categories,
    siteId,
    modified,
    onUpdate,
    onReset,
    onRemove,
    onClose,
}: {
    rule: FormRule;
    categories: string[] | null;
    siteId: number | undefined;
    modified: boolean;
    onUpdate: <K extends keyof FormRule>(field: K, value: FormRule[K]) => void;
    onReset: () => void;
    onRemove: () => void;
    onClose: () => void;
}) {
    const preview = usePatternPreview(rule.pattern, siteId);
    const id = rule.key;

    return (
        <div className="grid grid-cols-1 gap-4 border-t border-border bg-background/60 p-3.5 sm:grid-cols-2">
            <div className="space-y-1.5">
                <Label htmlFor={`${id}-pattern`}>Path</Label>
                <Input
                    id={`${id}-pattern`}
                    value={rule.pattern}
                    onChange={(event) => onUpdate('pattern', event.target.value)}
                    className="font-mono"
                    spellCheck={false}
                    autoComplete="off"
                />
                <PatternPreviewLine state={preview} />
                <PatternWarning pattern={rule.pattern} action={rule.action} />
                {rule.default && rule.pattern !== rule.default.pattern && (
                    <p className="text-xs text-muted-foreground">
                        Default: <span className="font-mono">{rule.default.pattern}</span>
                    </p>
                )}
            </div>
            <div className="space-y-1.5">
                <Label htmlFor={`${id}-description`}>Description</Label>
                <Input
                    id={`${id}-description`}
                    value={rule.description}
                    onChange={(event) => onUpdate('description', event.target.value)}
                    placeholder="Why this path is left out"
                />
            </div>
            {categories && (
                <div className="space-y-1.5">
                    <Label htmlFor={`${id}-category`}>Category</Label>
                    <Input
                        id={`${id}-category`}
                        value={rule.category}
                        onChange={(event) => onUpdate('category', event.target.value)}
                        list={`${id}-categories`}
                        placeholder="Other"
                    />
                    <datalist id={`${id}-categories`}>
                        {categories.map((category) => (
                            <option key={category} value={category} />
                        ))}
                    </datalist>
                </div>
            )}
            <div className="space-y-1.5">
                <span className="text-sm font-medium">Action</span>
                <div>
                    <ActionToggle
                        value={rule.action}
                        onChange={(action) => onUpdate('action', action)}
                        long
                    />
                </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2">
                {rule.default ? (
                    <button
                        type="button"
                        onClick={onReset}
                        disabled={!modified && rule.enabled}
                        className="text-sm text-destructive disabled:opacity-40"
                    >
                        Reset to default
                    </button>
                ) : (
                    <button type="button" onClick={onRemove} className="text-sm text-destructive">
                        Delete rule
                    </button>
                )}
                <button type="button" onClick={onClose} className="text-sm text-primary">
                    Close
                </button>
            </div>
        </div>
    );
}
