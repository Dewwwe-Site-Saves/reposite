import { Button } from '@/components/ui/button';

/** Shown by a section while its form differs from what is stored, held at the bottom of the screen so a long section never hides it. The submit button is the form's own. */
export function UnsavedBar({ onDiscard, saving }: { onDiscard: () => void; saving: boolean }) {
    return (
        <div className="sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-4 rounded-xl bg-secondary p-5 shadow-lg shadow-black/50">
            <span className="flex items-center gap-1.5 text-sm font-medium">
                <span className="size-1.5 rounded-full bg-warning" />
                You have unsaved changes
            </span>
            <div className="flex items-center gap-3">
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-primary"
                    onClick={onDiscard}
                    disabled={saving}
                >
                    Discard
                </Button>
                <Button type="submit" size="sm" disabled={saving}>
                    {saving ? 'Saving...' : 'Save changes'}
                </Button>
            </div>
        </div>
    );
}
