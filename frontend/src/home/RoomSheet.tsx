import { Droplets, Power, Sun, Thermometer, type LucideIcon } from "lucide-react";
import { useRef, useState } from "react";

import type { Home, HomeEntity } from "@/api/home";
import { Dialog } from "@/components/shared/Dialog";
import { cn } from "@/utils/cn";

import { reachable, useDo } from "./act";
import { DeviceCard } from "./board/DeviceCard";
import { NO_ROOM, roomsOf } from "./board/layout";
import { Pools } from "./board/Pools";
import { SceneButton } from "./board/cards";
import { colourOf } from "./colour";
import { byKind, isDead, isLightOn, isScene, isTile, isZone, keyOf, unitOf, zonesOf } from "./kinds";
import { pastKind } from "./past";
import { PastGraph } from "./PastGraph";
import { Slider } from "./Slider";
import { counts, shownIn, type Shown } from "./shows";
import { levelOf, SILENT } from "./state";
import { ShowOnToday } from "./today/ShowOnToday";
import { byReading, isReading } from "./words";

/** One room, opened: all its lights at once, how warm it was, and each of its devices, by what they're for. */

const GROUPS: [string, string[]][] = [
  ["Lights", ["light"]],
  ["Air", ["climate", "fan", "humidifier"]],
  ["Sound and screens", ["media_player"]],
  ["Doors and blinds", ["lock", "cover"]],
];

export function RoomSheet({ home, id, onClose }: { home: Home; id: string | null; onClose: () => void }) {
  const name = id === null ? undefined : home.areas.find((a) => a.id === id)?.name ?? NO_ROOM;
  return (
    <Dialog open={id !== null} onClose={onClose} title={name} widthClass="max-w-3xl">
      {id !== null && (
        <div className="hm hm-inroom">
          <RoomBody home={home} id={id} name={name!} />
        </div>
      )}
    </Dialog>
  );
}

function RoomBody({ home, id, name }: { home: Home; id: string; name: string }) {
  const act = useDo();
  const list = roomsOf(home).find((r) => r.id === id)?.list ?? [];
  const tiles = list.filter((e) => isTile(e, home.entities)).sort(byKind);
  const known = new Set(GROUPS.flatMap(([, d]) => d));
  const groups = [...GROUPS.map(([label, domains]) => ({ name: label, list: tiles.filter((e) => domains.includes(e.domain)) })), { name: "Everything else", list: tiles.filter((e) => !known.has(e.domain)) }].filter((g) => g.list.length > 0);
  const scenes = list.filter(isScene).sort((a, b) => a.name.localeCompare(b.name));
  const [temp, hum] = [shownIn(home, id, "temp"), shownIn(home, id, "hum")];
  // Its temperature is up there with its graph.
  const readings = list.filter((e) => isReading(e) && !e.aux && e !== temp?.e && e !== hum?.e).sort(byReading);
  const warm = temp?.e && !temp.silent && pastKind(temp.e) === "line" ? temp.e : null;
  const card = (e: HomeEntity, h: number) => <div key={keyOf(e)} style={{ height: h * 84 - 14 }}><DeviceCard e={e} heat={isZone(e) ? unitOf(home.entities, e)?.state === "heat" : undefined} zones={zonesOf(home.entities, e)} px={300} h={h} /></div>;
  if (list.length === 0) return <p className="hm-muted">Nothing is in this room yet. What you put in it in Home Assistant shows here.</p>;
  return (
    <>
      <Hero key={id} id={id} name={name} list={list} temp={warm ? null : temp} hum={hum} />
      {warm && (
        <div className="hm-tile hm-card !h-[218px]">
          <button type="button" className="hm-hit" aria-label={`Temperature, ${temp!.says}. Open`} onClick={() => act.open(keyOf(warm))} />
          <div className="flex items-start justify-between gap-3">
            <div className="hm-cap"><Thermometer width={16} height={16} aria-hidden /><b className="hm-cut">Temperature</b></div>
            <p className="hm-big end">{temp!.says}</p>
          </div>
          <PastGraph e={warm} onOpen={() => act.open(keyOf(warm))} className="min-h-0 flex-1" />
        </div>
      )}
      {scenes.length > 0 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label={`${name} scenes`}>
          {scenes.map((e) => <SceneButton key={keyOf(e)} e={e} />)}
        </div>
      )}
      {groups.map((g) => (
        <section key={g.name} aria-label={g.name}>
          <h3>{g.name}</h3>
          <div className="hm-cards">{g.list.map((e) => card(e, g.name === "Everything else" || (g.name === "Sound and screens" && g.list.every((x) => x.state !== "playing")) ? 1 : 2))}</div>
        </section>
      ))}
      {readings.length > 0 && (
        <section aria-label="Readings">
          <h3>Readings</h3>
          <div className="hm-cards">{readings.map((e) => card(e, pastKind(e) === null ? 1 : 2))}</div>
        </section>
      )}
      <ShowOnToday w={{ type: "room", size: "s", area: id, title: name }} />
    </>
  );
}

/** A number in the room's picture: a tap opens the sensor it's from. One that has gone quiet says that instead. */
function Gauge({ of, name, icon: Icon }: { of: Shown | null; name: string; icon: LucideIcon }) {
  const act = useDo();
  if (!of) return null;
  const says = of.silent ? SILENT : of.says;
  const inside = <><Icon width={18} height={18} aria-hidden />{says}</>;
  return of.e ? <button type="button" className="hm-chip" aria-label={`${name}: ${says}`} onClick={() => act.open(keyOf(of.e!))}>{inside}</button> : <span className="hm-chip">{inside}</span>;
}

function Hero({ id, name, list, temp, hum }: { id: string; name: string; list: HomeEntity[]; temp: Shown | null; hum: Shown | null }) {
  const act = useDo();
  const el = useRef<HTMLElement>(null);
  const [held, setHeld] = useState<number | null>(null);
  // (Not the ones that were left out of the room's lamp.)
  const lights = list.filter((e) => counts(e) && !isDead(e)).sort(byKind);
  const all = list.filter(counts).length;
  const on = lights.filter(isLightOn).length;
  const lit = lights.find(isLightOn);
  const online = list.some((e) => e.online);
  const gauges = (temp || hum) && (
    <>
      <Gauge of={temp} name="Temperature" icon={Thermometer} />
      <Gauge of={hum} name="Humidity" icon={Droplets} />
    </>
  );
  if (lights.length === 0) return gauges ? <div className="flex flex-wrap gap-2">{gauges}</div> : null;
  return (
    <section ref={el} aria-label="All lights" className={cn("hm-tile hm-hero", (on > 0 || held !== null) && "on", held !== null && "live")}>
      <Pools lights={list.filter(counts).sort(byKind)} held={held} />
      <div className="flex min-h-11 items-start gap-2">
        <p className="hm-grow pt-1 text-[17px] font-semibold">{on ? `${on} of ${all} light${all === 1 ? "" : "s"} on` : "Lights off"}</p>
        {gauges}
      </div>
      <div className="flex items-center gap-2.5">
        <Slider label={`Brightness, ${name}`} text="All lights" value={levelOf(lights)} colour={lit ? `color-mix(in srgb, ${colourOf(lit)} 62%, transparent)` : undefined} icon={<Sun className="h-[18px] w-[18px]" aria-hidden />} disabled={!online} onLive={setHeld} onSet={(v) => act.dimRoom(id, v)} />
        <button type="button" className={cn("hm-rb", on > 0 && "on")} role="switch" aria-checked={on > 0} aria-label={`All lights in ${name}`} onClick={() => reachable({ online }, el.current) && act.roomLights(id, on === 0)}><Power className="h-[18px] w-[18px]" aria-hidden /></button>
      </div>
    </section>
  );
}
