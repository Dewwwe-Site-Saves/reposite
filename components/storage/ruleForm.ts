import type { FormRule } from '@/components/storage/RuleRow';

/** A rule as the API takes it: texts left empty become null. */
export function toRuleInput(rule: FormRule) {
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
export function describeRuleError(message: string, rules: FormRule[]): string {
    const match = /^rules\.(\d+)\.\w+: (.*)$/.exec(message);
    if (!match) return message;
    const rule = rules[Number(match[1])];
    return `${rule?.pattern || 'A new rule'}: ${match[2]}`;
}
