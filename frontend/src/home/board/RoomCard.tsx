import { DoorOpen, Flame, Lightbulb, Music, Snowflake, Sun, WifiOff } from "lucide-react";
import { useRef, useState } from "react";

import type { HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

import { reachable, useDo } from "../act";
import { still } from "../alike";
import { byKind, isLightOn } from "../kinds";
import { usePress } from "../press";
import { Slider } from "../Slider";
import { levelOf, roomSays } from "../state";
import { Pools } from "./Pools";

/** A room, lit as it is. A tap goes in, its lamp switches the lights, a drag along it dims them. */

interface Props {
  id: string;
  name: string;
  lights: HomeEntity[];
  words: string;
  music: boolean;
  air: "cool" | "heat" | null;
  open: boolean;
  silent: boolean;
  /** Its box can be reached. */
  online: boolean;
  /** Twice the width, with a slider. */
  mid?: boolean;
}

/** What a card needs, worked out of everything in the home: little enough that it's only drawn again when the room changed. */
export function cardOf(id: string, name: string, list: HomeEntity[], all: HomeEntity[], mid?: boolean): Props {
  return { id, name, mid, ...roomSays(list, all), online: list.some((e) => e.online), lights: list.filter((e) => e.domain === "light" && e.state !== "unavailable").sort(byKind) };
}

function Card({ id, name, lights, words, music, air, open, silent, online, mid }: Props) {
  const act = useDo();
  const el = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState<number | null>(null);
  const on = lights.some(isLightOn);
  const level = levelOf(lights);
  const ok = () => reachable({ online }, el.current);
  const press = usePress({
    onTap: () => act.room(id),
    dim: lights.length > 0 && !mid ? { from: () => level, live: setHeld, end: (v) => { act.dimRoom(id, v); setHeld(null); } } : undefined,
    onStart: ok,
  });
  return (
    <div ref={el} className={cn("hm-tile hm-room", mid && "mid", (on || held !== null) && "on", held !== null && "live", !online && "hm-dead")} data-room={id}>
      <Pools lights={lights} held={held} />
      <button type="button" className="hm-hit" aria-label={`${name}: ${words}. Open`} {...press} />
      <span className="hm-marks" aria-hidden>
        {music && <Music width={16} height={16} />}
        {air && (air === "heat" ? <Flame width={16} height={16} /> : <Snowflake width={16} height={16} />)}
        {open && <DoorOpen width={16} height={16} className="warn" />}
        {silent && <WifiOff width={16} height={16} className="warn" />}
      </span>
      {lights.length > 0 && <button type="button" className={cn("hm-sw", on && "on")} role="switch" aria-checked={on} aria-label={`All lights in ${name}`} onClick={() => ok() && act.roomLights(id, !on)}><i><Lightbulb width={17} height={17} aria-hidden /></i></button>}
      <div className="hm-tx"><b>{name}</b><span>{held !== null ? `${held}%` : words}</span></div>
      {mid && lights.length > 0 && (
        <div className="hm-up">
          <Slider label={`Brightness, ${name}`} text="" value={level} icon={<Sun className="h-[18px] w-[18px]" aria-hidden />} disabled={!online} onLive={setHeld} onSet={(v) => act.dimRoom(id, v)} />
        </div>
      )}
    </div>
  );
}
export const RoomCard = still(Card);
