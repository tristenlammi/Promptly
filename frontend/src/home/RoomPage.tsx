import { Droplets, Power, Sun, Thermometer, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import type { Home, HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

import { reachable, useDo } from "./act";
import { NO_ROOM, roomsOf } from "./board/layout";
import { Pools } from "./board/Pools";
import { Tile } from "./board/Tile";
import { wideKind } from "./board/wide";
import { WideTile } from "./board/WideTile";
import { Readings, SceneButton } from "./board/widgets";
import { byKind, isDead, isLightOn, isScene, isTile, isZone, keyOf, unitOf } from "./kinds";
import { Slider } from "./Slider";
import { counts, shownIn, type Shown } from "./shows";
import { levelOf, SILENT } from "./state";
import { byReading, isReading } from "./words";

/** One room: how it is, all its lights at once, and each of its devices, by what they're for. */

const GROUPS: [string, string[]][] = [
  ["Lights", ["light"]],
  ["Air", ["climate", "fan", "humidifier"]],
  ["Sound and screens", ["media_player"]],
  ["Doors and blinds", ["lock", "cover"]],
];

export function RoomPage({ home, id }: { home: Home; id: string }) {
  const act = useDo();
  const rooms = roomsOf(home).filter((r) => r.id);
  const area = home.areas.find((a) => a.id === id);
  const list = rooms.find((r) => r.id === id)?.list ?? [];
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tab = tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (tab) tabs.current!.scrollLeft = tab.offsetLeft - 60;
  }, [id]);

  const tiles = list.filter((e) => isTile(e, home.entities)).sort(byKind);
  const known = new Set(GROUPS.flatMap(([, d]) => d));
  const groups = [...GROUPS.map(([name, domains]) => ({ name, list: tiles.filter((e) => domains.includes(e.domain)) })), { name: "Everything else", list: tiles.filter((e) => !known.has(e.domain)) }].filter((g) => g.list.length > 0);
  const scenes = list.filter(isScene).sort((a, b) => a.name.localeCompare(b.name));
  // The temperature and the humidity are up in the room's own picture.
  const said = [shownIn(home, id, "temp"), shownIn(home, id, "hum")];
  const readings = list.filter((e) => isReading(e) && !e.aux && !said.some((s) => s?.e === e)).sort(byReading);
  return (
    <>
      <div ref={tabs} className="hm-tabs" role="tablist" aria-label="Rooms">
        {rooms.map((r) => <button key={r.id} type="button" className="hm-chip" role="tab" aria-selected={r.id === id} onClick={() => act.room(r.id)}>{r.name}</button>)}
      </div>
      <Hero key={id} id={id} name={area?.name ?? NO_ROOM} list={list} temp={said[0]} hum={said[1]} />
      {scenes.length > 0 && <div className="hm-strip bleed" role="group" aria-label={`${area?.name} scenes`}>{scenes.map((e) => <SceneButton key={keyOf(e)} e={e} />)}</div>}
      {groups.length > 0 && (
        <div className="hm-sects">
          {groups.map((g) => {
            const wide = (e: HomeEntity) => ["air", "sound"].includes(wideKind(e) ?? "");
            const units = g.list.reduce((n, e) => n + (wide(e) ? 2 : 1), 0);
            return (
              <section key={g.name} aria-label={g.name} style={{ "--n": Math.min(6, units), "--n4": Math.min(4, units) } as CSSProperties}>
                <h3 className="hm-sect">{g.name}</h3>
                <div className="hm-tiles">
                  {g.list.map((e) => <div key={keyOf(e)} className={cn("hm-w", wide(e) && "m")}>{wide(e) ? <WideTile e={e} /> : <Tile e={e} heat={isZone(e) ? unitOf(home.entities, e)?.state === "heat" : undefined} />}</div>)}
                </div>
              </section>
            );
          })}
        </div>
      )}
      {readings.length > 0 && <><h3 className="hm-sect">Readings</h3><Readings list={readings} label={`${area?.name} readings`} /></>}
      {list.length === 0 && <p className="hm-muted">Nothing is in this room yet. What you put in it in Home Assistant shows here.</p>}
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
  const level = levelOf(lights);
  const online = list.some((e) => e.online);
  return (
    <section ref={el} aria-label={name} className={cn("hm-tile hm-hero", (on > 0 || held !== null) && "on", held !== null && "live", all === 0 && "low")} style={{ viewTransitionName: "hm-room" } as CSSProperties}>
      <Pools lights={list.filter(counts).sort(byKind)} held={held} />
      <div className="flex items-start gap-2">
        <div className="hm-grow">
          <h2>{name}</h2>
          {all > 0 && <p>{on ? `${on} of ${all} light${all === 1 ? "" : "s"} on` : "Lights off"}</p>}
        </div>
        <Gauge of={temp} name="Temperature" icon={Thermometer} />
        <Gauge of={hum} name="Humidity" icon={Droplets} />
      </div>
      {lights.length > 0 && (
        <div className="flex items-center gap-2.5">
          <Slider label={`Brightness, ${name}`} text="All lights" value={level} icon={<Sun className="h-[18px] w-[18px]" aria-hidden />} disabled={!online} onLive={setHeld} onSet={(v) => act.dimRoom(id, v)} />
          <button type="button" className={cn("hm-rb", on > 0 && "on")} role="switch" aria-checked={on > 0} aria-label={`All lights in ${name}`} onClick={() => reachable({ online }, el.current) && act.roomLights(id, on === 0)}><Power className="h-[18px] w-[18px]" aria-hidden /></button>
        </div>
      )}
    </section>
  );
}
