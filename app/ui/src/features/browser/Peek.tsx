import { ArrowLeft, SquareArrowOutUpRight, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import type { PpWebState, PpWebTab } from "@/lib/shell";
import { Fav } from "./Fav";
import { hostOf, web } from "./store";

/** As long as the card takes to come up and to go down (`browser.css`). */
const COMES = 240;
const GOES = 170;
const still = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const END = "pp:peek-end";
/** Closes it, as Escape and a click beside it do. */
export const endPeek = () => window.dispatchEvent(new Event(END));

/** Shift and a click: the page a link leads to, over the one it is on. */
export function Peek({ state }: { state: PpWebState }) {
  const { peek } = state;
  return peek && state.panel !== "vault" ? <Card key={peek.id} tab={peek} /> : null;
}

/**
 * The card is drawn here, and the page is the system's own window in it, which cannot slide along:
 * it is laid in once the card is there, and taken out before it goes (`lay.ts`).
 */
function Card({ tab }: { tab: PpWebTab }) {
  const [now, setNow] = useState<"comes" | "there" | "goes">("comes");
  const { id } = tab;
  const over = useRef(false);
  useEffect(() => {
    const due = setTimeout(() => setNow((n) => (n === "comes" ? "there" : n)), still() ? 0 : COMES);
    let last = 0;
    const end = () => {
      if (over.current) return;
      over.current = true;
      setNow("goes");
      last = window.setTimeout(() => void web("peek-end"), still() ? 0 : GOES);
    };
    window.addEventListener(END, end);
    return () => {
      clearTimeout(due);
      clearTimeout(last);
      window.removeEventListener(END, end);
    };
  }, []);
  useEffect(() => {
    if (now === "there") void web("focus", { id });
  }, [now, id]);
  const host = hostOf(tab.url).replace(/^www\./, "");
  const title = tab.title && tab.title !== hostOf(tab.url) ? tab.title : "";
  return (
    <div className={cn("peek", now)} data-peek onPointerDown={(e) => e.target === e.currentTarget && endPeek()}>
      <section className="card" aria-label={`Quick look at ${title || host}`}>
        <header>
          {tab.back ? (
            <button type="button" className="ib" title="Back" aria-label="Back" onClick={() => void web("back", { id })}>
              <ArrowLeft className="i" />
            </button>
          ) : null}
          <Fav url={tab.url} app={tab.app} />
          <p title={tab.url}>
            {title ? <b>{title}</b> : null}
            <span>{host}</span>
          </p>
          <button type="button" className="keep" onClick={() => void web("peek-keep")}>
            <SquareArrowOutUpRight className="i" /> Open as a tab
          </button>
          <button type="button" className="ib" title="Close (Esc)" aria-label="Close" onClick={endPeek}>
            <X className="i" />
          </button>
        </header>
        <div className="page">
          <Fav url={tab.url} app={tab.app} size={36} />
          {now === "there" ? <div data-peek-page /> : null}
        </div>
      </section>
    </div>
  );
}
