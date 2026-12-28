import { Languages, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Spinner } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { PpWebState, PpWebTab } from "@/lib/shell";
import { foreign } from "./convert";
import { stage, useDrag } from "./drag";
import { savable } from "./keep";
import { ownLanguage } from "./languages";
import { useWebStore, web } from "./store";

/** Many pages say they are in a language they are not in. English is known by its small words. */
const ENGLISH = /\b(the|and|of|to|is|for|with|you|your|are|this|that|from|how|what|our)\b/gi;
function isEnglish(words: string): boolean {
  const all = words.split(/\s+/).length;
  return (words.match(ENGLISH)?.length ?? 0) > all * 0.1;
}

/** Is the page in a language the person may not read? Then there is a button for it. */
export function otherTongue(tab: PpWebTab, own: string): boolean {
  if (!tab.tongue || !savable(tab)) return false;
  const [lang, words] = tab.tongue;
  return foreign(words, lang, own) && !(own.startsWith("en") && isEnglish(words));
}

/** Translates the page, or shows its own words again. */
export function startTurn(tab: PpWebTab, again = false) {
  const own = ownLanguage(useWebStore.getState().look.language);
  const on = again || !tab.turned || tab.turned.back;
  void web("turn", { id: tab.id, on, text: own[1], kind: own[0] });
}

/** In the address bar, on a page in another language. */
export function TurnButton({ tab }: { tab: PpWebTab }) {
  const own = ownLanguage(useWebStore((s) => s.look.language));
  const { turned } = tab;
  if (!turned && !otherTongue(tab, own[0])) return null;
  const on = !!turned && !turned.back;
  const label = on ? "Show this page as it was written" : `Translate this page into ${own[1]}`;
  return (
    <button type="button" className={cn("ib", on && "on")} title={label} aria-label={label} aria-pressed={on} onClick={() => startTurn(tab)}>
      <Languages className="i" />
    </button>
  );
}

/** What is said of it at the top of the page: while the first of it comes, a moment after, and when it fails. */
export function TurnBar({ state }: { state: PpWebState }) {
  const drag = useDrag((s) => s.id !== null);
  const tab = state.tabs.find((t) => t.id === state.active);
  if (!tab?.turned || tab.turned.back || state.panel || state.peek || drag) return null;
  return <Bar key={tab.id} tab={tab} turned={tab.turned} />;
}

function Bar({ tab, turned }: { tab: PpWebTab; turned: NonNullable<PpWebTab["turned"]> }) {
  const box = useRef<HTMLDivElement>(null);
  const { busy, error, from, to } = turned;
  // What comes later, as the page is scrolled, comes quietly.
  const [now, setNow] = useState<"first" | "done" | "quiet">(busy ? "first" : "quiet");
  useEffect(() => {
    if (!busy) setNow((n) => (n === "first" ? "done" : n));
  }, [busy]);
  useEffect(() => {
    if (now !== "done") return;
    const due = setTimeout(() => setNow("quiet"), 6000);
    return () => clearTimeout(due);
  }, [now]);
  useLayoutEffect(() => {
    const pane = stage.panes.find((p) => p.id === tab.id)?.area;
    if (box.current && pane) Object.assign(box.current.style, { top: `${pane[1]}px`, left: `${Math.round((pane[0] + pane[2] - box.current.offsetWidth) / 2)}px` });
  });
  if (now === "quiet" && !error) return null;
  return (
    <div ref={box} data-bubble className="turn">
      <div>
        {error ? (
          <span role="alert">{error}</span>
        ) : (
          <span role="status">
            {now === "first" ? <Spinner size="sm" label="Translating" /> : null}
            {now === "first" ? `Translating into ${to}` : from ? `${from} to ${to}` : `Now in ${to}`}
          </span>
        )}
        {error ? (
          <button type="button" onClick={() => startTurn(tab, true)}>
            {from ? "Go on" : "Try again"}
          </button>
        ) : null}
        <button type="button" onClick={() => startTurn(tab)}>
          {error && !from ? "Close" : now === "first" && !error ? "Stop" : "Show the original"}
        </button>
        {now === "first" || error ? null : (
          <button type="button" className="x" title="Close" aria-label="Close" onClick={() => setNow("quiet")}>
            <X />
          </button>
        )}
      </div>
    </div>
  );
}
