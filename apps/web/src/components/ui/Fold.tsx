/**
 * A section folded to one line, opened on a tap: for what's only worth reading now and then (settings, detail behind a
 * figure already shown). `onToggle` lets a section load its data only once it is opened.
 */
export function Fold({ title, hint, onToggle, children }: { title: string; hint?: string; onToggle?: (open: boolean) => void; children: React.ReactNode }) {
  return (
    <details className="rounded-xl border border-line bg-surface px-3.5" onToggle={onToggle ? (e) => onToggle(e.currentTarget.open) : undefined}>
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium text-ink">
        {title}
        {hint && <span className="text-xs font-normal text-ink-muted">· {hint}</span>}
      </summary>
      <div className="pb-3.5">{children}</div>
    </details>
  );
}
