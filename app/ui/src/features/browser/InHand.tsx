import { useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/cn";
import type { PpWebState } from "@/lib/shell";
import { useDrag } from "./drag";
import { Fav } from "./Fav";

/**
 * What is in hand goes from one way of lying to another, onto the bar or off it, into a group or
 * among the pinned ones, and gets there smoothly. Otherwise it is where the pointer has it.
 */
function useSlip(way: string) {
  const at = useRef<HTMLDivElement>(null);
  const was = useRef<{ way: string; left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const e = at.current;
    if (!e) return void (was.current = null);
    const had = was.current;
    if (had && had.way !== way && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      // Without what is still on its way.
      e.getAnimations?.().forEach((a) => a.id === "slip" && a.cancel());
      const now = e.getBoundingClientRect();
      e.animate?.([{ translate: `${had.left - now.left}px ${had.top - now.top}px` }, { translate: "0px 0px" }], { id: "slip", duration: 190, easing: "cubic-bezier(.2,.8,.2,1)" });
    }
    const { left, top } = e.getBoundingClientRect();
    was.current = { way, left, top };
  });
  return at;
}

/** The tab or group that is being dragged: on the bar, or under the pointer. */
export function InHand({ state }: { state: PpWebState }) {
  const { id, group, whole, x, y, bar, settling, target } = useDrag();
  const hand = useSlip(!bar ? "off" : bar.tile ? "tile" : `row ${bar.x}`);
  const tab = state.tabs.find((t) => t.id === id);
  const small = target.kind === "list" && target.into !== null;
  const at = bar ? { transform: `translate(${bar.x}px, ${bar.y}px)`, width: bar.width, height: bar.height } : { transform: `translate(${x - 14}px, ${y - 15}px)` };
  const look = cn("hand", bar && "stuck", bar && bar.width < 90 && "bare");
  const held = state.groups.find((g) => g.id === group);
  if (held) {
    const own = state.tabs.filter((t) => t.group === held.id);
    return (
      <div ref={hand} className={look} aria-hidden style={at}>
        <i className="swatch" style={{ background: `var(--tile-${held.colour})` }} />
        <span className="n">{held.name || own[0]?.title || "Group"}</span>
      </div>
    );
  }
  if (!tab || settling) return null;
  const all = whole ? (state.splits.find((s) => s.tabs.includes(tab.id))?.tabs ?? []).map((t) => state.tabs.find((x) => x.id === t)).filter((t) => t !== undefined) : [tab];
  return (
    <div ref={hand} className={cn(look, small && "small")} aria-hidden style={at}>
      {all.map((t) => (
        <Fav key={t.id} url={t.url} app={t.app} size={bar?.tile ? 18 : 16} />
      ))}
      <span className="n">{all.length > 1 ? `${all.length} pages` : tab.title || "New tab"}</span>
    </div>
  );
}
