import { Minus, Plus } from "lucide-react";
import { forwardRef, useCallback, useEffect, useRef, useState, type ComponentProps, type ComponentType, type ReactNode } from "react";

import { Button, type ButtonProps } from "@/components/shared/Button";
import { Card } from "@/components/shared/Card";
import { EmptyState as SharedEmptyState } from "@/components/shared/EmptyState";
import { tileColour } from "@/components/shared/Mark";
import { ProgressBar as SharedBar, ProgressRing as SharedRing } from "@/components/shared/Progress";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { cn } from "@/utils/cn";

/*
 * The older names of the shared parts, for the apps that were built from
 * this kit. They all draw what is in ``@/components/shared`` (its README.md
 * says what to use for what); new screens import from there. What stands here
 * in full is only for these apps.
 */

export { Card };
export { Section } from "@/components/shared/Section";
export { List, ListRow } from "@/components/shared/ListRow";
export { IconButton } from "@/components/shared/IconButton";
export { Segmented } from "@/components/shared/Segmented";
export { Chip } from "@/components/shared/Chip";
export { Field, Select, TextArea, TextInput } from "@/components/shared/Field";
export { Toggle } from "@/components/shared/Toggle";

/** The shared Button, with its icon as ``icon``. */
export const ItemButton = forwardRef<HTMLButtonElement, Omit<ButtonProps, "leftIcon"> & { icon?: ReactNode }>(function ItemButton({ icon, type = "button", ...rest }, ref) {
  return <Button ref={ref} type={type} leftIcon={icon} {...rest} />;
});

/** A labelled number: ``<Stat label="Volume" value="12,450" unit="kg" delta="+8%" />`` */
export function Stat({
  label,
  value,
  unit,
  delta,
  tone = "neutral",
  icon: Icon,
  className,
  onClick,
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  delta?: ReactNode;
  tone?: "neutral" | "good" | "bad" | "accent";
  icon?: ComponentType<{ className?: string }>;
  className?: string;
  onClick?: () => void;
}) {
  return (
    <Card className={cn("flex flex-col gap-1", className)} onClick={onClick}>
      <div className="flex items-center gap-1.5 ui-small font-medium">
        {Icon && <Icon className="h-3.5 w-3.5" />}
        <span className="truncate">{label}</span>
      </div>
      <div className="flex items-baseline gap-1">
        <span
          className={cn(
            "text-2xl font-semibold tabular-nums tracking-tight",
            tone === "accent" ? "text-[var(--item-accent)]" : "text-[var(--text)]",
          )}
        >
          {value}
        </span>
        {unit && <span className="text-sm text-[var(--text-muted)]">{unit}</span>}
      </div>
      {delta && (
        <span
          className={cn(
            "text-xs font-medium tabular-nums",
            tone === "good" && "text-[var(--success)]",
            tone === "bad" && "text-[var(--danger)]",
            (tone === "neutral" || tone === "accent") && "text-[var(--text-muted)]",
          )}
        >
          {delta}
        </span>
      )}
    </Card>
  );
}

/** The width an element actually gets (the AI panel takes a column on
 *  desktop, so screen breakpoints overstate it). Attach the returned ref. */
export function useWidth<T extends HTMLElement = HTMLDivElement>(): [(el: T | null) => void, number] {
  const [width, setWidth] = useState(0);
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    ro.current = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.current.observe(el);
  }, []);
  return [ref, width];
}

export function StatGrid({ children, className }: { children: ReactNode; className?: string }) {
  const [ref, width] = useWidth();
  return <div ref={ref} className={cn("grid gap-3", width >= 600 ? "grid-cols-4" : "grid-cols-2", className)}>{children}</div>;
}

/** − value + with big targets; ``step`` and bounds; tap the value to type. */
export function Stepper({
  value,
  onChange,
  step = 1,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  unit,
  label,
  ariaLabel = label,
  decimals,
  className,
}: {
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  unit?: string;
  label?: string;
  /** Its name for a screen reader when nothing visible is wanted. */
  ariaLabel?: string;
  decimals?: number;
  className?: string;
}) {
  const places = decimals ?? (String(step).split(".")[1]?.length || 0);
  const set = (v: number) => onChange(Math.min(max, Math.max(min, Number(v.toFixed(places)))));
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      {label && <span className="ui-small font-medium">{label}</span>}
      <div className="ui-field ui-fieldbox !gap-0 !p-0">
        <button
          type="button"
          aria-label={`Less${ariaLabel ? ` ${ariaLabel}` : ""}`}
          onClick={() => set(value - step)}
          className="ui-ib"
        >
          <Minus className="h-4 w-4" />
        </button>
        <input
          inputMode="decimal"
          aria-label={ariaLabel}
          value={Number.isFinite(value) ? String(value) : ""}
          onChange={(e) => {
            const n = parseFloat(e.target.value.replace(",", "."));
            if (Number.isFinite(n)) set(n);
            else if (e.target.value === "") onChange(min);
          }}
          onFocus={(e) => e.currentTarget.select()}
          className="text-center font-semibold tabular-nums"
        />
        {unit && <span className="pr-1 text-xs text-[var(--text-muted)]">{unit}</span>}
        <button
          type="button"
          aria-label={`More${ariaLabel ? ` ${ariaLabel}` : ""}`}
          onClick={() => set(value + step)}
          className="ui-ib"
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

/** The item kit's empty state. Draws the one shared style
 *  (``@/components/shared/EmptyState``); kept here for its item-flavoured
 *  props (an icon component, ``text``). */
export function EmptyState({
  icon: Icon,
  title,
  text,
  action,
  className,
  compact,
}: {
  icon?: ComponentType<{ className?: string }>;
  title: ReactNode;
  text?: ReactNode;
  action?: ReactNode;
  className?: string;
  compact?: boolean;
}) {
  return (
    <SharedEmptyState
      icon={Icon ? <Icon className={compact ? "h-4 w-4" : "h-5 w-5"} /> : undefined}
      title={title}
      description={text}
      action={action}
      compact={compact}
      className={className}
    />
  );
}

/** The shared ring and bar, in the app's own colour. */
export function ProgressRing({ color = "var(--item-accent)", ...rest }: ComponentProps<typeof SharedRing>) {
  return <SharedRing color={color} {...rest} />;
}

export function ProgressBar({ color = "var(--item-accent)", ...rest }: ComponentProps<typeof SharedBar>) {
  return <SharedBar color={color} {...rest} />;
}

/** Somebody who has no account here (a contact, a player): first letters on a
 *  colour that goes with the name. It is always beside the name itself, so a
 *  screen reader skips it. */
export function Avatar({ name, src, size = 36, className }: { name: string; src?: string | null; size?: number; className?: string }) {
  return (
    <span aria-hidden className="contents">
      <UserAvatar name={name} avatarUrl={src} color={tileColour(name)} size={size} initialsCount={2} className={className} />
    </span>
  );
}

/** The one main action on a phone, floating above the tab bar. New screens
 *  give ``action`` to the shared PageHeader instead. */
export function Fab({ label, icon: Icon, onClick }: { label: string; icon: ComponentType<{ className?: string }>; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="ui-float bottom-[calc(76px+env(safe-area-inset-bottom,0px))] md:hidden">
      <Icon className="h-6 w-6" />
    </button>
  );
}

/** A horizontal row that scrolls on a phone (chips, day strips). */
export function ScrollRow({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] md:mx-0 md:px-0", className)}>{children}</div>;
}

/** The page body of a tab: padded, centred, room for the phone tab bar. */
export function Page({ children, className, wide }: { children: ReactNode; className?: string; wide?: boolean }) {
  return (
    <div className={cn("mx-auto flex w-full flex-col gap-5 px-4 py-4 md:px-6 md:py-6", wide ? "max-w-6xl" : "max-w-3xl", className)}>
      {children}
    </div>
  );
}

/** Focus an element once it mounts (sheets, inline editors). */
export function useAutoFocus<T extends HTMLElement>(when = true) {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    if (when) window.setTimeout(() => ref.current?.focus(), 60);
  }, [when]);
  return ref;
}
