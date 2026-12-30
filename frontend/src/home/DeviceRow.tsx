import { ChevronRight } from "lucide-react";

import type { Home, HomeEntity } from "@/api/home";

import { reachable, useDo } from "./act";
import { still } from "./alike";
import { says } from "./board/DeviceCard";
import { Toggle } from "./controls/parts";
import { Round } from "./icons";
import { isDead, isZone, keyOf, lit, tapSwitches, unitOf } from "./kinds";

/** A device in a list: what it is, how it is, and its switch if it has one. */
function RowBody({ e, room, heat }: { e: HomeEntity; room?: string; heat?: boolean }) {
  const act = useDo();
  const on = lit(e) && !isDead(e);
  return (
    <div className="hm-li">
      <Round e={e} heat={heat} />
      <button type="button" className="hm-grow min-h-11 rounded-lg text-left" onClick={() => act.open(keyOf(e))}>
        <span className="nm">{e.name}</span>
        <span className="st">{[says(e), room].filter(Boolean).join(", ")}</span>
      </button>
      {tapSwitches(e) && !isDead(e) ? <Toggle on={on} label={e.name} onFlip={() => reachable(e) && act.flip(e)} /> : <ChevronRight className="mr-3 h-[18px] w-[18px] shrink-0 text-[var(--text-muted)]" aria-hidden />}
    </div>
  );
}
const One = still(RowBody);

export function DeviceRows({ home, list, label }: { home: Home; list: HomeEntity[]; label: string }) {
  const rooms = new Map(home.areas.map((a) => [a.id, a.name]));
  return (
    <ul className="hm-list" aria-label={label}>
      {list.map((e) => <li key={keyOf(e)}><One e={e} room={e.area ? rooms.get(e.area) : undefined} heat={isZone(e) ? unitOf(home.entities, e)?.state === "heat" : undefined} /></li>)}
    </ul>
  );
}
