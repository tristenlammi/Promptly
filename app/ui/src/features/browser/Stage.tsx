import { ArrowLeft, ArrowRight, Columns2, Columns3, GripHorizontal, Maximize2, Rows2, X } from "lucide-react";
import { useRef, useState } from "react";
import { ContextMenu, type MenuEntry } from "@/components/ui";
import type { PpWebState, PpWebTab } from "@/lib/shell";
import { cn } from "@/lib/cn";
import { grab, useDrag } from "./drag";
import { Fav } from "./Fav";
import { HistoryPage } from "./history/HistoryPage";
import { columns, dragged, GAP, type Area } from "./geometry";
import { useLay } from "./lay";
import { NewTab } from "./NewTab";
import { Peek } from "./Peek";
import { shown, web } from "./store";
import { Trouble } from "./Trouble";

const at = ([l, t, r, b]: Area, from: Area): React.CSSProperties => ({ left: l - from[0], top: t - from[1], width: r - l, height: b - t });

/** The room for the pages: one, or up to three side by side, and Passwords in their place or over them. */
export function Stage({ state, round }: { state: PpWebState; round: number }) {
  const area = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<number[] | null>(null);
  const box = useLay(state, area, sizes, round);
  const drag = useDrag();
  const now = shown(state);
  const inHand = drag.id !== null ? state.tabs.find((t) => t.id === drag.id) : undefined;

  // While a tab is held over the pages, they make room for it.
  const aimed = drag.target.kind === "page" && inHand && !drag.settling ? drag.target.at : null;
  const others = now.tabs.filter((t) => t.id !== drag.id);
  const list: { tab: PpWebTab; held: boolean }[] = (aimed === null ? now.tabs : others).map((tab) => ({ tab, held: false }));
  if (aimed !== null && inHand) list.splice(aimed, 0, { tab: inHand, held: true });
  const split = list.length > 1;
  const inner: Area = split ? [box[0] + 3, box[1] + 3, box[2] - 3, box[3] - 3] : box;
  const cols = columns(inner, aimed === null ? (sizes ?? now.sizes) : list.map(() => 1));
  const vault = state.panel === "vault";

  return (
    <div ref={area} className={cn("sheet", split && !vault && "split", drag.id !== null && "moving", drag.settling && "settling")}>
      {vault ? <Corners round={round} /> : null}
      <HistoryPage state={state} />
      {vault
        ? null
        : list.map(({ tab, held }, i) => {
            const picture = drag.pictures[tab.id];
            return (
              <div key={tab.id} className={cn("pane", split && tab.id === state.active && "on", held && "held")} style={at(cols[i]!, box)}>
                {held ? (
                  <div className="landing">
                    <Fav url={tab.url} app={tab.app} size={40} />
                    <b>{tab.title || "New tab"}</b>
                  </div>
                ) : !tab.url ? (
                  <NewTab id={tab.id} narrow={split} first={list.find((t) => !t.held && !t.tab.url)?.tab.id === tab.id} />
                ) : tab.trouble && aimed === null ? (
                  <Trouble tab={tab} trouble={tab.trouble} />
                ) : drag.id !== null && picture ? (
                  <img src={picture} alt="" draggable={false} className="picture" />
                ) : aimed !== null ? (
                  <div className="landing plain">
                    <Fav url={tab.url} app={tab.app} size={40} />
                  </div>
                ) : null}
                <Corners round={split ? 8 : round} />
                {split && drag.id === null ? <Grip tab={tab} state={state} at={i} of={list.length} /> : null}
              </div>
            );
          })}
      {!vault && split && drag.id === null
        ? cols.slice(0, -1).map((c, i) => (
            <Divider
              key={i}
              style={{ left: c[2] - box[0], width: GAP, top: 3, bottom: 3 }}
              onDrag={(dx) => setSizes(dragged(now.sizes, i, dx, inner[2] - inner[0]))}
              onEnd={() => {
                if (sizes) void web("sizes", { sizes }).then(() => setSizes(null));
              }}
              onEven={() => void web("sizes", { sizes: now.sizes.map(() => 1) })}
            />
          ))
        : null}
      <Peek state={state} />
      {drag.target.kind === "full" || drag.target.kind === "apart" ? (
        <p className="full" role="status">
          <Columns3 className="i" /> {drag.target.kind === "full" ? "Three pages side by side is the most" : "Only tabs of the same group go side by side"}
        </p>
      ) : null}
    </div>
  );
}

/** A page is a square window of the system's. These give it the corners. */
function Corners({ round }: { round: number }) {
  if (!round) return null;
  return (
    <>
      {["tl", "tr", "bl", "br"].map((c) => (
        <i key={c} aria-hidden className={`corner ${c}`} style={{ width: round, height: round }} />
      ))}
    </>
  );
}

function Grip({ tab, state, at, of }: { tab: PpWebTab; state: PpWebState; at: number; of: number }) {
  const items: MenuEntry[] = [
    { label: "Move left", icon: <ArrowLeft />, disabled: at === 0, onSelect: () => void web("split", { id: tab.id, at: at - 1 }) },
    { label: "Move right", icon: <ArrowRight />, disabled: at === of - 1, onSelect: () => void web("split", { id: tab.id, at: at + 2 }) },
    { label: "Same width for all", icon: <Columns2 />, onSelect: () => void web("sizes", { sizes: Array<number>(of).fill(1) }) },
    {},
    { label: "Take out of the split", icon: <Maximize2 />, onSelect: () => void web("unsplit", { id: tab.id }).then(() => web("select", { id: tab.id })) },
    { label: "Unsplit", icon: <Rows2 />, onSelect: () => void web("unsplit", { id: tab.id, on: true }) },
    ...(tab.pinned ? [] : [{ label: "Close tab", icon: <X />, onSelect: () => void web("close", { id: tab.id }) }]),
  ];
  // Pressed on it is dragged, clicked it opens the same menu as a right-click does.
  const menu = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    e.currentTarget.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left, clientY: r.bottom + 4 }));
  };
  return (
    <ContextMenu items={items}>
      <button type="button" data-grip className={cn("grip", tab.id === state.active && "on")} title="Drag to move, click for more" aria-label={`Move ${tab.title || "this page"}`} onPointerDown={(e) => grab(e, tab.id)} onClick={menu}>
        <GripHorizontal className="i" />
      </button>
    </ContextMenu>
  );
}

function Divider({ style, onDrag, onEnd, onEven }: { style: React.CSSProperties; onDrag: (dx: number) => void; onEnd: () => void; onEven: () => void }) {
  const from = useRef<number | null>(null);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Width of the pages"
      tabIndex={0}
      title="Drag to resize, double-click to make them the same"
      className="divider"
      style={style}
      onPointerDown={(e) => {
        from.current = e.clientX;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => from.current !== null && onDrag(e.clientX - from.current)}
      onPointerUp={() => {
        from.current = null;
        onEnd();
      }}
      onDoubleClick={onEven}
      onKeyDown={(e) => e.key === "Enter" && onEven()}
    />
  );
}
