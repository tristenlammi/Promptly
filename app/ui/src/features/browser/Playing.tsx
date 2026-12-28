import { Pause, Play, SkipForward, X } from "lucide-react";
import { cn } from "@/lib/cn";
import type { PpWebState } from "@/lib/shell";
import { Fav } from "./Fav";
import { hostOf, shown, web } from "./store";

/** What plays in a tab that is not in sight, under the tabs: pause it, skip it, or go there. */
export function Playing({ state, rail }: { state: PpWebState; rail: boolean }) {
  const { playing } = state;
  const tab = state.tabs.find((t) => t.id === playing?.id);
  if (!playing || !tab || (state.showing && !state.panel && shown(state).tabs.includes(tab))) return null;
  const { title, by, on, can, next } = playing;
  const turn = on ? "Pause" : "Play";
  const where = by || hostOf(tab.url).replace(/^www\./, "");
  return (
    <div className={cn("playing", on && "on")} role="group" aria-label={on ? "Playing in another tab" : "Paused in another tab"}>
      <button type="button" className="what" title={`${title}\n${where}\nGo to this tab`} aria-label={`Go to ${title}`} onClick={() => void web("select", { id: tab.id })}>
        <Fav url={tab.url} app={tab.app} size={rail ? 16 : 24} />
        <span>
          <b>{title}</b>
          <small>{where}</small>
        </span>
      </button>
      {can ? (
        <button type="button" className="ib" title={turn} aria-label={turn} onClick={() => void web("playing", { text: "turn" })}>
          {on ? <Pause className="i" /> : <Play className="i" />}
        </button>
      ) : null}
      {next ? (
        <button type="button" className="ib next" title="Next" aria-label="Next" onClick={() => void web("playing", { text: "next" })}>
          <SkipForward className="i" />
        </button>
      ) : null}
      <button type="button" className="away" title="Hide this" aria-label="Hide this" onClick={() => void web("playing", { text: "away" })}>
        <X className="i" />
      </button>
    </div>
  );
}
