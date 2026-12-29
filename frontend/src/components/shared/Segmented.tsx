import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "@/utils/cn";

import { Count } from "./Count";

export interface Segment<V extends string = string> {
  value: V;
  label: ReactNode;
  /** Its name, where the label is only an icon. */
  name?: string;
  count?: number | null;
  disabled?: boolean;
}

/**
 * One of a few: the parts of an app, or Day / Week / Month. A grey track and
 * a thumb that slides. Two to four options; more than that is a list or a
 * menu. Left and Right (and Home, End) move it; Tab goes past it as one stop.
 *
 *   <Segmented label="View" value={view} onChange={setView}
 *     options={[{ value: "week", label: "Week" }, { value: "month", label: "Month" }]} />
 *
 * tabs   it changes what is shown below (role "tablist"); otherwise it is a
 *        setting (role "radiogroup"). The shared PageHeader sets it for you.
 * Full width: ``className="w-full"``.
 */
export function Segmented<V extends string>({
  value,
  onChange,
  options,
  label,
  tabs,
  size = "md",
  className,
}: {
  value: V;
  onChange: (v: V) => void;
  options: Segment<V>[];
  label?: string;
  tabs?: boolean;
  /** "lg" is there for older screens and is the same as "md". */
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);
  const at = options.findIndex((o) => o.value === value);

  // Where the thumb lies: measured, because words differ in width and the
  // whole thing may be stretched.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      const on = el.querySelector<HTMLElement>("[data-on]");
      setThumb((was) => {
        if (!on?.offsetWidth) return null;
        return was && was.x === on.offsetLeft && was.w === on.offsetWidth ? was : { x: on.offsetLeft, w: on.offsetWidth };
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const b of el.querySelectorAll("button")) ro.observe(b);
    return () => ro.disconnect();
  }, [value, options.length]);

  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: 0, End: 0 }[e.key];
    if (step === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const n = options.length;
    const from = Math.max(0, at);
    const order = e.key === "Home" ? options.map((_, i) => i) : e.key === "End" ? options.map((_, i) => n - 1 - i) : options.map((_, i) => (from + step * (i + 1) + n * n) % n);
    const next = order.find((i) => !options[i].disabled);
    if (next === undefined) return;
    const button = root.current?.querySelectorAll("button")[next];
    button?.focus();
    button?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    if (next !== at) onChange(options[next].value);
  };

  return (
    <div ref={root} role={tabs ? "tablist" : "radiogroup"} aria-label={label} data-size={size} data-measured={thumb ? "" : undefined} onKeyDown={onKeyDown} className={cn("ui-seg", className)}>
      {thumb && <span aria-hidden className="ui-seg-thumb" style={{ width: thumb.w, transform: `translateX(${thumb.x}px)` }} />}
      {options.map((o, i) => {
        const on = i === at;
        return (
          <button
            key={o.value}
            type="button"
            role={tabs ? "tab" : "radio"}
            aria-checked={tabs ? undefined : on}
            aria-selected={tabs ? on : undefined}
            aria-label={o.count ? `${o.name ?? (typeof o.label === "string" ? o.label : "")}, ${o.count}` : o.name}
            data-on={on ? "" : undefined}
            tabIndex={on || (at < 0 && i === 0) ? 0 : -1}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
          >
            {o.label}
            <Count n={o.count} />
          </button>
        );
      })}
    </div>
  );
}
