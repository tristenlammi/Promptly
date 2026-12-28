import { Ellipsis } from "lucide-react";
import { createContext, useContext, useRef, useState, type CSSProperties } from "react";

import type { HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

import { reachable, useDo } from "../act";
import { still } from "../alike";
import { colourOf } from "../colour";
import { playButton } from "../controls/media";
import { Eq, Round } from "../icons";
import { canDim, isDead, keyOf, lit, shut, tapSwitches } from "../kinds";
import { usePress } from "../press";
import { reading } from "../state";
import { isReading, stateWords } from "../words";

/**
 * One device as a tile. A tap does the obvious thing (a light, a plug, a
 * fan, a zone switches; music pauses; an open lock locks) or else opens its
 * controls; holding it, or its "…", always opens them. A light is dimmed by
 * dragging along its tile. Nothing is ever unlocked or opened from here.
 */

export function useTile(e: HomeEntity) {
  const act = useDo();
  const el = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState<number | null>(null);
  const key = keyOf(e);
  const switches = tapSwitches(e);
  const music = e.domain === "media_player" && !switches && ["playing", "paused", "buffering"].includes(e.state) ? playButton(e) : null;
  const locks = e.domain === "lock" && shut(e) === false && e.state !== "locking";
  const open = () => act.open(key);
  const tap = () => {
    if (!switches && !music && !locks) return open();
    if (!reachable(e, el.current)) return;
    if (isDead(e)) return open();
    if (switches) act.flip(e);
    else void act.send(e, music ? music.action : "lock");
  };
  const press = usePress({
    onTap: tap,
    onHold: open,
    dim: canDim(e) && e.state !== "unavailable" ? { from: () => (e.state === "on" ? (e.bri ?? 100) : 0), live: setHeld, end: (v) => { act.dim(e, v); setHeld(null); } } : undefined,
    onStart: () => reachable(e, el.current),
  });
  return { el, held, press, open, switches, music, locks };
}

export const says = (e: HomeEntity) => (isReading(e) && !isDead(e) ? reading(e) : stateWords(e));

/** Says which room each device is in as well: set where devices are picked, and two "Ceiling light"s sit side by side. */
export const Where = createContext<((e: HomeEntity) => string | undefined) | null>(null);

function TileBody({ e, heat }: { e: HomeEntity; /** For an air con's zone: its unit is heating. */ heat?: boolean }) {
  const { el, held, press, open, switches, music, locks } = useTile(e);
  const light = e.domain === "light";
  const on = held !== null || (lit(e) && !isDead(e));
  const room = useContext(Where)?.(e);
  const words = held !== null ? `${held}%` : room ? `${says(e)}, ${room}` : says(e);
  const act = switches ? "" : music ? `. ${music.words}` : locks ? ". Lock it" : "";
  return (
    <div
      ref={el}
      className={cn("hm-tile", on && "on", held !== null && "live", !e.online && "hm-dead")}
      style={light ? ({ "--v": (held ?? e.bri ?? 100) / 100, "--c": colourOf(e) } as CSSProperties) : undefined}
    >
      {light && <i className="hm-lvl" aria-hidden />}
      <button type="button" className="hm-hit" {...(switches ? { role: "switch", "aria-checked": on } : {})} aria-label={`${e.name}, ${words}${act}`} {...press} />
      <Round e={e} heat={heat} />
      {(switches || music || locks) && <button type="button" className="hm-more" aria-label={`${e.name}, more`} onClick={open}><Ellipsis className="h-[18px] w-[18px]" aria-hidden /></button>}
      <div className="hm-tx">
        <b>{e.name}</b>
        <span className={cn(e.online && isDead(e) && "warn")}>{e.domain === "media_player" && e.state === "playing" && <Eq />}{words}</span>
      </div>
    </div>
  );
}
export const Tile = still(TileBody);
