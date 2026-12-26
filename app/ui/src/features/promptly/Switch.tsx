import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/format";

export interface SideChoice<V extends string = string> {
  value: V;
  label: string;
  icon: ReactNode;
  /** What came up on it while another was showing. */
  count?: number;
  what?: string;
  title?: string;
}

/**
 * The switch between the sides of the app. What marks the one you are on slides to where you go,
 * at once, also when that side takes a moment to come. `small`: only the icons.
 */
export function Switch<V extends string>({ sides, value, onChange, small }: { sides: SideChoice<V>[]; value: V | null; onChange: (to: V) => boolean; small?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const [going, setGoing] = useState<{ from: V | null; to: V } | null>(null);
  // It holds until the side has changed, whichever it became.
  if (going && going.from !== value) setGoing(null);
  const at = going && going.from === value ? going.to : value;

  useLayoutEffect(() => {
    const [b, t] = [box.current, thumb.current];
    if (!b || !t) return;
    const lay = () => {
      const on = b.querySelector<HTMLElement>("[data-on]");
      t.style.opacity = on ? "1" : "0";
      if (!on) return;
      t.style.width = `${on.offsetWidth}px`;
      t.style.transform = `translateX(${on.offsetLeft}px)`;
    };
    lay();
    // Only from here on does it slide: the first time it is simply there.
    const ready = requestAnimationFrame(() => t.classList.add("slides"));
    if (typeof ResizeObserver === "undefined") return () => cancelAnimationFrame(ready);
    // The letters may come in later, and a dot makes a side wider.
    const again = new ResizeObserver(lay);
    for (const e of b.querySelectorAll("button")) again.observe(e);
    return () => (cancelAnimationFrame(ready), again.disconnect());
  }, [at, small, sides.length]);

  const go = (to: V) => {
    if (!onChange(to) || to === value) return setGoing(null);
    setGoing({ from: value, to });
    // It did not come (Projects is at work, say): back to where it is.
    setTimeout(() => setGoing((g) => (g?.to === to ? null : g)), 2500);
  };
  return (
    <div ref={box} role="radiogroup" aria-label="Which side of the app" className={cn("switch", small && "small")}>
      <span ref={thumb} aria-hidden className="thumb" />
      {sides.map((s) => (
        <button key={s.value} type="button" role="radio" aria-checked={value === s.value} data-on={at === s.value ? "" : undefined} title={s.title ?? (small ? s.label : undefined)} onClick={() => go(s.value)}>
          {s.icon}
          <SideName {...s} small={small} />
        </button>
      ))}
    </div>
  );
}

/** A side's name, with a dot when something came up on it while another was showing. */
export function SideName({ label, count = 0, what, small }: Pick<SideChoice, "label" | "count" | "what"> & { small?: boolean }) {
  return (
    <>
      <span className={small ? "sr-only" : undefined}>{label}</span>
      {count > 0 ? (
        <>
          <span aria-hidden className="news" />
          <span className="sr-only">
            , {plural(count, "thing")} {what}
          </span>
        </>
      ) : null}
    </>
  );
}
