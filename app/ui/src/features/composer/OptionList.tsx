import { Check } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/cn";

/** One choice in a picker. */
export interface OptionItem {
  id: string;
  label: ReactNode;
  /** A line under the label: what it means, or why it can't be chosen. */
  description?: ReactNode;
  /** Something small on the right ("Default", "New thread"). */
  hint?: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  selected?: boolean;
  tone?: "warning";
  /** Not one of the choices: the list never opens on it. */
  aside?: boolean;
  onSelect: () => void;
}

export interface OptionGroup {
  id: string;
  heading?: ReactNode;
  /** A sentence under the heading. */
  note?: ReactNode;
  items: OptionItem[];
}

/**
 * A keyboard-first list for a picker popover: arrows (and Home/End) move, Enter or Space
 * picks, disabled items are skipped. Focuses itself when shown, starting on the selected item.
 */
export function OptionList({ groups, label, className }: { groups: OptionGroup[]; label: string; className?: string }) {
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const enabled = useMemo(() => flat.filter((i) => !i.disabled), [flat]);
  const [active, setActive] = useState<string | null>(
    () => (enabled.find((i) => i.selected) ?? enabled.find((i) => !i.aside))?.id ?? null,
  );
  const ref = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const domId = (id: string) => `${baseId}-${id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!active) return;
    document.getElementById(domId(active))?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const move = (delta: number) => {
    if (!enabled.length) return;
    const i = enabled.findIndex((x) => x.id === active);
    const next = i < 0 ? (delta > 0 ? 0 : enabled.length - 1) : (i + delta + enabled.length) % enabled.length;
    setActive(enabled[next]!.id);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") move(1);
    else if (e.key === "ArrowUp") move(-1);
    else if (e.key === "Home") setActive(enabled[0]?.id ?? null);
    else if (e.key === "End") setActive(enabled[enabled.length - 1]?.id ?? null);
    else if (e.key === "Enter" || e.key === " ") {
      const item = enabled.find((x) => x.id === active);
      if (item) item.onSelect();
    } else return;
    e.preventDefault();
  };

  return (
    <div
      ref={ref}
      role="listbox"
      aria-label={label}
      tabIndex={0}
      aria-activedescendant={active ? domId(active) : undefined}
      onKeyDown={onKeyDown}
      className={cn("flex flex-col gap-1 outline-none", className)}
    >
      {groups.map((g) => (
        <div key={g.id} role="group" aria-label={typeof g.heading === "string" ? g.heading : undefined}>
          {g.heading ? (
            <div className="px-2 pb-1 pt-1.5 text-2xs font-medium uppercase tracking-wide text-fg-subtle">{g.heading}</div>
          ) : null}
          {g.note ? <p className="px-2 pb-1.5 text-xs text-fg-muted">{g.note}</p> : null}
          {g.items.map((item) => (
            <div
              key={item.id}
              id={domId(item.id)}
              role="option"
              aria-selected={!!item.selected}
              aria-disabled={item.disabled || undefined}
              onMouseMove={() => !item.disabled && active !== item.id && setActive(item.id)}
              onClick={() => !item.disabled && item.onSelect()}
              className={cn(
                "flex cursor-default select-none items-start gap-2 rounded-md px-2 py-1.5",
                item.id === active && !item.disabled && "bg-hover",
                item.disabled && "opacity-55",
                "[&_svg]:size-3.5 [&_svg]:shrink-0",
              )}
            >
              <span className={cn("mt-0.5 text-fg-subtle", item.tone === "warning" && "text-warning-text")}>
                {item.icon ?? <Check className={cn(!item.selected && "invisible")} />}
              </span>
              <span className="min-w-0 flex-1">
                <span
                  className={cn("block truncate text-sm text-fg", item.tone === "warning" && "text-warning-text", item.selected && "font-medium")}
                >
                  {item.label}
                </span>
                {item.description ? <span className="block text-xs text-fg-muted">{item.description}</span> : null}
              </span>
              {item.hint ? <span className="mt-0.5 shrink-0 text-2xs text-fg-subtle">{item.hint}</span> : null}
              {item.icon && item.selected ? <Check aria-hidden className="mt-0.5 text-accent-text" /> : null}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
