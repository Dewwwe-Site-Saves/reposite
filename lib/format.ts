/** Display helpers shared by server and client components. */

import { CMS_LABELS, type ComponentType } from './engine/inventory/types';
import type { AlertType } from './constants';
import type { ChangeSubjectType, InventoryChangeEntry } from './inventory';

export function formatDuration(ms: number): string {
    const secs = Math.round(ms / 1000);
    if (secs < 60) return `${secs}s`;
    return `${Math.floor(secs / 60)}m ${secs % 60}s`;
}

export function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

const RELATIVE_UNITS: [limit: number, seconds: number, unit: string][] = [
    [3600, 60, 'minute'],
    [86_400, 3600, 'hour'],
    [30 * 86_400, 86_400, 'day'],
    [365 * 86_400, 30 * 86_400, 'month'],
    [Infinity, 365 * 86_400, 'year'],
];

/** `9 days ago`: how long before `now` a date was, in the largest unit that fits. Under a minute, and for a date in the future (two clocks that disagree), `just now`. */
export function formatRelative(date: Date, now: Date): string {
    const seconds = Math.floor((now.getTime() - date.getTime()) / 1000);
    if (seconds < 60) return 'just now';
    const [, size, unit] = RELATIVE_UNITS.find(([limit]) => seconds < limit)!;
    const count = Math.floor(seconds / size);
    return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

/** Labels for the run options, e.g. ["Full", "No git"]. */
export function optionLabels(fullDownload: boolean, skipGit: boolean, long = false): string[] {
    const labels: string[] = [];
    if (fullDownload) labels.push(long ? 'Full download' : 'Full');
    if (skipGit) labels.push('No git');
    return labels;
}

/** Product name of a detected CMS. The raw id for one this build does not know: a row written by a newer version. */
export function cmsLabel(cms: string): string {
    return (CMS_LABELS as Record<string, string>)[cms] ?? cms;
}

/** Component types in the order the interface lists them, with their plural heading. */
export const COMPONENT_TYPE_LABELS: Record<ComponentType, string> = {
    plugin: 'Plugins',
    'mu-plugin': 'Must-use plugins',
    module: 'Modules',
    theme: 'Themes',
};

const ALERT_TYPE_LABELS: Record<AlertType, string> = {
    'backup-failed': 'Backup failed',
    'inventory-failed': 'Inventory failed',
    'backup-interrupted': 'Backup interrupted',
    'inventory-changed': 'Inventory changed',
};

/** What an alert says in two words. The raw type for one this build does not know. */
export function alertTypeLabel(type: string): string {
    return (ALERT_TYPE_LABELS as Record<string, string>)[type] ?? type;
}

/** What an inventory change is about, in the singular: one line names one thing. */
export const CHANGE_TYPE_LABELS: Record<ChangeSubjectType, string> = {
    plugin: 'Plugin',
    'mu-plugin': 'Must-use plugin',
    module: 'Module',
    theme: 'Theme',
    file: 'File',
    dir: 'Folder',
};

/** The singular name of what a stored change is about. The raw type for one this build does not know. */
export function changeTypeLabel(type: string): string {
    return (CHANGE_TYPE_LABELS as Record<string, string>)[type] ?? type;
}

/** `Forms 2.1.0 (forms)` for a component, the path for a file or a folder. */
export function changeSubject(
    change: Pick<InventoryChangeEntry, 'ref' | 'name' | 'version'>,
): string {
    if (change.name === null) return change.ref;
    return `${change.name}${change.version ? ` ${change.version}` : ''} (${change.ref})`;
}
