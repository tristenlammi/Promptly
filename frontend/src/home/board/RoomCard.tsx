import { DoorOpen, Flame, Lightbulb, Music, Snowflake, Sun, WifiOff } from "lucide-react";
import { createContext, useContext, useState } from "react";

import type { Home, HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

import { reachable, useDo } from "../act";
import { still } from "../alike";
import { colourOf } from "../colour";
import { byKind, isLightOn } from "../kinds";
import { Slider } from "../Slider";
import { counts, roomShows, shownIn } from "../shows";
import { levelOf, roomSays } from "../state";
import { isReading } from "../words";
import { GAP_IN, insideOf, Shell } from "./DeviceCard";
import { thingsIn } from "./layout";
import { Lines, linesIn } from "./Lines";
import { Pools } from "./Pools";

/** A room, lit as it is: its lamps as pools of light, all of them with one button; and with room for it, what is in it, line by line. */

interface Props {
  home: Home;
  id: string;
  name: string;
  list: HomeEntity[];
  px: number;
  h: number;
}

/** The page is being customised: a card says so when it needs a choice, and only then. */
export const Customising = createContext(false);

/** What a room has lines for. Its lights are its lamp and its slider; one by one only when there are several. */
export function linesOf(home: Home, id: string, list: HomeEntity[]): HomeEntity[] {
  const said = [shownIn(home, id, "temp")?.e, shownIn(home, id, "hum")?.e];
  const things = thingsIn(home, list).filter((e) => !said.includes(e) && !(e.domain === "climate" && e.x?.zone));
  const lights = things.filter(counts);
  const rest = things.filter((e) => !counts(e)).sort((a, b) => Number(isReading(a)) - Number(isReading(b)) || byKind(a, b));
  return [...(lights.length > 1 || rest.length === 0 ? lights.sort(byKind) : []), ...rest];
}

const TOP = 126; // the picture of it, when there are lines under it

function Card({ home, id, name, list, px, h }: Props) {
  const act = useDo();
  const [held, setHeld] = useState<number | null>(null);
  const says = roomSays(home, id, list);
  const choose = useContext(Customising) && roomShows(home, id).several.includes("temp");
  const online = list.some((e) => e.online);
  const lights = list.filter((e) => counts(e) && e.state !== "unavailable").sort(byKind);
  const on = lights.some(isLightOn);
  const level = levelOf(lights);
  const lit = lights.find(isLightOn);
  const lines = linesOf(home, id, list);
  const label = `${name}: ${[says.words, says.missing].filter(Boolean).join(". ")}`;
  const marks = (
    <span className="hm-marks" aria-hidden>
      {says.music && <Music width={16} height={16} />}
      {says.air && (says.air === "heat" ? <Flame width={16} height={16} /> : <Snowflake width={16} height={16} />)}
      {says.open && <DoorOpen width={16} height={16} className="warn" />}
      {says.silent && <WifiOff width={16} height={16} className="warn" />}
    </span>
  );

  // Nothing in it gives light: its name, its temperature, and its things.
  if (lights.length === 0) {
    const numbers = says.words && !/^\d+ things?$/.test(says.words) && says.words !== "Lights off" ? says.words : "";
    return (
      <Shell label={label} onOpen={() => act.room(id)} away={!online} data-room={id}>
        <div className="hm-cap">
          <b className="hm-cut">{name}</b>
          {marks}
          {says.missing && !choose && lines.length > 0
            ? <span className="ml-auto flex-none">{px < 226 ? "No answer" : says.missing}</span>
            : <span className="ml-auto !text-[15px] !font-medium !text-[var(--text)]">{choose ? "Choose a sensor" : numbers}</span>}
        </div>
        {lines.length > 0 ? <Lines home={home} room={name} list={lines} px={px} high={insideOf(h) - 22 - 6} /> : <p className="hm-muted text-[13px]">{says.missing || (numbers ? "" : says.words)}</p>}
      </Shell>
    );
  }

  const below = h > 2 ? insideOf(h) - TOP + 12 : 0;
  const drawn = below > 40 && linesIn(px, below) > 0 && lines.length > 0;
  const slides = px >= 226;
  return (
    <div className={cn("hm-tile hm-roomy", (on || held !== null) && "on", held !== null && "live", !online && "hm-dead")} data-room={id}>
      <button type="button" className="hm-hit" aria-label={`${label}. Open`} onClick={() => act.room(id)} />
      <div className="hm-room">
        <Pools lights={lights} held={held} />
        {!slides && marks}
        <button type="button" className={cn("hm-sw", on && "on")} role="switch" aria-checked={on} aria-label={`All lights in ${name}`} onClick={(ev) => reachable({ online }, ev.currentTarget.closest(".hm-tile")) && act.roomLights(id, !on)}><i><Lightbulb width={17} height={17} aria-hidden /></i></button>
        <div className={cn("hm-tx", slides ? "mr-11" : "mt-auto")}>
          <b>{name}</b>
          {(says.words || held !== null) && <span>{slides && marks}{held !== null ? `${held}%` : says.words}</span>}
          {says.missing && <span>{says.missing}</span>}
          {choose && <span className="hm-choose">Choose a sensor</span>}
        </div>
        {slides && (
          <div className="hm-up">
            <Slider label={`Brightness, ${name}`} text="" value={level} colour={lit ? `color-mix(in srgb, ${colourOf(lit)} 62%, transparent)` : undefined} icon={<Sun className="h-[18px] w-[18px]" aria-hidden />} disabled={!online} onLive={setHeld} onSet={(v) => act.dimRoom(id, v)} />
          </div>
        )}
      </div>
      {drawn && <div className="hm-under"><Lines home={home} room={name} list={lines} px={px} high={below - GAP_IN + 4} /></div>}
    </div>
  );
}
export const RoomCard = still(Card);
