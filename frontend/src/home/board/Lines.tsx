import type { ReactNode } from "react";

import type { Home, HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

import { reachable, useDo } from "../act";
import { still } from "../alike";
import { Toggle } from "../controls/parts";
import { Round } from "../icons";
import { isDead, isEntrance, isMoving, isZone, keyOf, lit, shut, tapSwitches, unitOf } from "../kinds";
import { nameIn } from "../words";
import { says } from "./DeviceCard";
import { LINE } from "./sizes";

/** Several devices in one card, a line each: what it is, how it is, and its switch. */

function OneLine({ e, heat, room }: { e: HomeEntity; heat?: boolean; /** Whose card it is in. */ room?: string }) {
  const act = useDo();
  const on = lit(e) && !isDead(e);
  const door = e.domain === "lock" || isEntrance(e);
  return (
    <div className={cn("hm-line", !e.online && "hm-dead")}>
      <Round e={e} heat={heat} size={15} />
      <button type="button" className="hm-line-open" aria-label={`${e.name}, ${says(e)}. Open`} onClick={() => act.open(keyOf(e))}>
        <span className="hm-cut hm-grow">{nameIn(e, room)}</span>
        {!(tapSwitches(e) && !isDead(e) && ["On", "Off"].includes(says(e))) && <span className="hm-line-says">{says(e)}</span>}
      </button>
      {tapSwitches(e) && !isDead(e) ? (
        <Toggle on={on} label={e.name} onFlip={() => reachable(e) && act.flip(e)} />
      ) : door && shut(e) === false && !isMoving(e) ? (
        <button type="button" className="hm-btn !min-h-9 !px-3 !text-[13px]" aria-label={`${e.domain === "lock" ? "Lock" : "Close"}, ${e.name}`} onClick={() => reachable(e) && void act.send(e, e.domain === "lock" ? "lock" : "close")}>{e.domain === "lock" ? "Lock" : "Close"}</button>
      ) : null}
    </div>
  );
}
export const Line = still(OneLine);

/** How many lines go in a card this wide and this high (its inside, in pixels): two beside each other only when one column is too short. */
export const linesIn = (px: number, high: number, n = 99) => {
  const down = Math.max(0, Math.floor(high / LINE));
  return px >= 500 && n > down ? down * 2 : down;
};

/** As many as fit. How many don't is for the card's own line to say (``leftOver``). */
export function Fitted<T>({ list, px, high, draw }: { list: T[]; px: number; high: number; draw: (it: T) => ReactNode }) {
  const down = Math.max(0, Math.floor(high / LINE));
  return <div className="hm-lines" data-slim={px < 226 || undefined} data-two={(px >= 500 && list.length > down) || undefined}>{list.slice(0, linesIn(px, high, list.length)).map(draw)}</div>;
}
export const leftOver = (n: number, px: number, high: number) => {
  const left = n - linesIn(px, high, n);
  return left > 0 ? `${left} more` : undefined;
};

export function Lines({ home, list, room, px, high }: { home: Home; list: HomeEntity[]; room?: string; px: number; high: number }) {
  return <Fitted list={list} px={px} high={high} draw={(e) => <Line key={keyOf(e)} e={e} room={room} heat={isZone(e) ? unitOf(home.entities, e)?.state === "heat" : undefined} />} />;
}
