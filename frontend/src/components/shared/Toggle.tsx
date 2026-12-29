import type { ReactNode } from "react";

import { cn } from "@/utils/cn";

/**
 * On or off, and it happens at once (a choice that waits for Save is a tick).
 * ``label`` names it for a screen reader.
 *
 *   <Toggle label="Birthdays" checked={on} onChange={setOn} />
 *
 * In a list of settings use ``ToggleRow``: the whole line turns it.
 */
export function Toggle({ checked, onChange, label, disabled, id, className }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; id?: string; className?: string }) {
  return (
    <button id={id} type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} className={cn("ui-toggle ui-reach", className)}>
      <span className="ui-toggle-track" />
    </button>
  );
}

/** A line of settings with a switch at the end. */
export function ToggleRow({ title, detail, leading, checked, onChange, disabled, className }: { title: ReactNode; detail?: ReactNode; leading?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; className?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)} data-two={detail ? "" : undefined} className={cn("ui-row", className)}>
      {leading && <span className="flex shrink-0 items-center text-[var(--text-muted)]">{leading}</span>}
      <span className="min-w-0 flex-1">
        <span className="ui-row-title block">{title}</span>
        {detail && <span className="ui-row-second block">{detail}</span>}
      </span>
      <span className="ui-toggle-track shrink-0" />
    </button>
  );
}
