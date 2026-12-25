import { cn } from "@/lib/cn";
import type { PpWebState } from "@/lib/shell";
import { useDrag } from "./drag";
import { Fav } from "./Fav";

/** The tab or group that is being dragged, under the pointer. */
export function InHand({ state }: { state: PpWebState }) {
  const { id, group, whole, x, y, settling, target } = useDrag();
  const tab = state.tabs.find((t) => t.id === id);
  const small = target.kind === "list" && target.into !== null;
  const at = { transform: `translate(${x - 14}px, ${y - 15}px)` };
  const held = state.groups.find((g) => g.id === group);
  if (held) {
    const own = state.tabs.filter((t) => t.group === held.id);
    return (
      <div className="hand" aria-hidden style={at}>
        <i className="swatch" style={{ background: `var(--tile-${held.colour})` }} />
        <span className="n">{held.name || own[0]?.title || "Group"}</span>
      </div>
    );
  }
  if (!tab || settling) return null;
  const all = whole ? (state.splits.find((s) => s.tabs.includes(tab.id))?.tabs ?? []).map((t) => state.tabs.find((x) => x.id === t)).filter((t) => t !== undefined) : [tab];
  return (
    <div className={cn("hand", small && "small")} aria-hidden style={at}>
      {all.map((t) => (
        <Fav key={t.id} url={t.url} app={t.app} />
      ))}
      <span className="n">{all.length > 1 ? `${all.length} pages` : tab.title || "New tab"}</span>
    </div>
  );
}
