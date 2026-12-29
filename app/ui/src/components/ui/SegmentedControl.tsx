import * as RTG from "@radix-ui/react-toggle-group";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface Segment<V extends string = string> {
  value: V;
  label: ReactNode;
  icon?: ReactNode;
  /** Accessible name when the label is only an icon. */
  "aria-label"?: string;
  disabled?: boolean;
}

/** One of a few, all visible: Build/Plan, Light/Dark/System, Unified/Split. What marks the chosen
 *  one slides to it. */
export function SegmentedControl<V extends string = string>({
  value,
  onChange,
  segments,
  size = "md",
  wide,
  className,
  ...aria
}: {
  value: V;
  onChange: (value: V) => void;
  segments: Segment<V>[];
  size?: "sm" | "md";
  /** As wide as what it is in, in equal parts. */
  wide?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);
  // Measured, because words differ in width and the whole of it may be stretched.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const on = el.querySelector<HTMLElement>('[data-state="on"]');
      setThumb((was) => {
        if (!on?.offsetWidth) return null;
        return was && was.x === on.offsetLeft && was.w === on.offsetWidth ? was : { x: on.offsetLeft, w: on.offsetWidth };
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const again = new ResizeObserver(measure);
    for (const b of el.querySelectorAll("button")) again.observe(b);
    return () => again.disconnect();
  }, [value, segments.length]);

  return (
    <RTG.Root
      ref={box}
      type="single"
      value={value}
      onValueChange={(v) => {
        if (v) onChange(v as V);
      }}
      aria-label={aria["aria-label"]}
      data-size={size}
      data-wide={wide || undefined}
      data-measured={thumb ? "" : undefined}
      className={cn("ui-seg", className)}
    >
      {thumb ? <span aria-hidden className="ui-seg-thumb" style={{ width: thumb.w, transform: `translateX(${thumb.x}px)` }} /> : null}
      {segments.map((s) => (
        <RTG.Item key={s.value} value={s.value} disabled={s.disabled} aria-label={s["aria-label"]}>
          {s.icon}
          {s.label}
        </RTG.Item>
      ))}
    </RTG.Root>
  );
}
