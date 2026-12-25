import { useEffect, useRef } from "react";
import { cn } from "@/lib/cn";
import type { PpWebState } from "@/lib/shell";
import { useResolvedTheme } from "@/app/ThemeController";
import { useDrag } from "./drag";
import { Elsewhere } from "./Elsewhere";
import { Fav } from "./Fav";
import { useBrowserKeys } from "./keys";
import { ChatPanel } from "./chat";
import { ImportDialog } from "./Import";
import { LayoutPicker } from "./LayoutPicker";
import { ClearData } from "./history/ClearData";
import { Folders, MarkInHand, Marks, Shelf } from "./Marks";
import { Picked } from "./Picked";
import { useProfileChange } from "./Profiles";
import { Stage } from "./Stage";
import { loadMarks, useWebStore, web } from "./store";
import { TabList } from "./TabList";
import { Address, ChatButton, Downloads, handle, More, Nav, StarButton } from "./TopBar";
import { AskNever } from "./VaultLock";

/** The parts of the browser that stand in the window's top row, in the layout that has one row. */
export function BrowserTools({ state }: { state: PpWebState }) {
  const tab = state.tabs.find((t) => t.id === state.active) ?? null;
  return (
    <>
      <Nav tab={tab} />
      <div className="mid" data-handle>
        <Address tab={tab} state={state} />
      </div>
      <ChatButton />
      <Downloads state={state} />
      <More state={state} tab={tab} />
    </>
  );
}

/**
 * The browser side. The pages themselves are the system's own windows under this one, which is
 * see-through where they are (`lay.ts`, `web/stack.rs`), so menus and what is dragged can be
 * drawn over them.
 */
export function BrowserSide({ state }: { state: PpWebState }) {
  const look = useWebStore((s) => s.look);
  const choosing = useWebStore((s) => s.choosing);
  const tab = state.tabs.find((t) => t.id === state.active) ?? null;
  useBrowserKeys();
  const body = useRef<HTMLElement>(null);
  useProfileChange(state, body);
  const dark = useResolvedTheme() === "dark";
  useEffect(() => void web("theme", { on: dark }), [dark]);

  useEffect(() => {
    document.documentElement.dataset.browsing = "";
    void web("icons").then((icons) => icons && useWebStore.setState((s) => ({ icons: { ...(icons as Record<string, string>), ...s.icons } })));
    return () => void delete document.documentElement.dataset.browsing;
  }, []);
  useEffect(() => {
    if (!state.extension) return;
    void loadMarks();
    const again = setInterval(() => void loadMarks(), 10_000);
    return () => clearInterval(again);
  }, [state.extension]);

  const { layout, side, marks } = look;
  const more = (
    <>
      <ChatButton />
      <Downloads state={state} />
      <More state={state} tab={tab} />
    </>
  );
  return (
    <main ref={body} className={cn("br", layout, side, state.maximised && "large")}>
      {layout === "row" && marks ? <Marks /> : null}
      <div className="body">
        <TabList
          state={state}
          head={
            layout === "side" ? (
              <>
                <div className="sidehead" data-handle>
                  <Nav tab={tab} />
                  <span className="sp" data-handle />
                  <StarButton tab={state.panel === "vault" ? null : tab} ready={state.extension} />
                  {more}
                </div>
                <Address tab={tab} state={state} small />
                {marks ? <Shelf /> : null}
              </>
            ) : undefined
          }
        />
        <div className="main">
          {layout === "rows" ? (
            <>
              <div className="tools" data-handle {...handle}>
                <Nav tab={tab} />
                <Address tab={tab} state={state} />
                {more}
              </div>
              {marks ? <Marks /> : null}
            </>
          ) : null}
          <Stage state={state} round={10} />
        </div>
        {look.chat ? <ChatPanel state={state} /> : null}
      </div>
      {state.panel === "site" || state.panel === "passkey" ? (
        <div className={cn("behind", state.panel === "passkey" && "asks")} onPointerDown={() => void web("panel", {})}>
          <div className="passwords" data-passwords style={state.panel_height || state.panel === "passkey" ? { height: state.panel_height ?? 260 } : undefined} onPointerDown={(e) => e.stopPropagation()} />
        </div>
      ) : null}
      <Folders />
      <InHand state={state} />
      <MarkInHand />
      <Picked state={state} />
      {choosing ? <LayoutPicker /> : null}
      <AskNever />
      <ClearData />
      <ImportDialog state={state} />
      <Elsewhere />
    </main>
  );
}

/** The tab that is being dragged, under the pointer. */
function InHand({ state }: { state: PpWebState }) {
  const { id, whole, x, y, settling } = useDrag();
  const tab = state.tabs.find((t) => t.id === id);
  if (!tab || settling) return null;
  const all = whole ? (state.splits.find((s) => s.tabs.includes(tab.id))?.tabs ?? []).map((t) => state.tabs.find((x) => x.id === t)).filter((t) => t !== undefined) : [tab];
  return (
    <div className="hand" aria-hidden style={{ transform: `translate(${x + 10}px, ${y + 8}px)` }}>
      {all.map((t) => (
        <Fav key={t.id} url={t.url} app={t.app} />
      ))}
      <span className="n">{all.length > 1 ? `${all.length} pages` : tab.title || "New tab"}</span>
    </div>
  );
}
