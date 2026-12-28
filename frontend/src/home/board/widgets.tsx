import { Check, Lightbulb, Power } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import type { Home, HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

import { reachable, useDo } from "../act";
import { still } from "../alike";
import { kelvin } from "../colour";
import { iconOf, sceneIcon } from "../icons";
import { byKind, isDead, isLightOn, isScene, isTile, isZone, keyOf, lit, tapSwitches, unitOf, zonesOf } from "../kinds";
import { looseDevices } from "../SortSheet";
import { follows } from "../state";
import { byReading, isReading } from "../words";
import { itemsOf, speakerFor, speakersOf, type Widget, type WidgetSize } from "./layout";
import { cardOf, RoomCard } from "./RoomCard";
import { says, Tile } from "./Tile";
import { WideTile } from "./WideTile";

/**
 * What each kind of widget draws. A widget only ever draws from the home's
 * devices as the page already has them, so it can show nothing that isn't in
 * this home.
 */

const heats = (home: Home, e: HomeEntity) => (isZone(e) ? unitOf(home.entities, e)?.state === "heat" : undefined);

export function Tiles({ home, list }: { home: Home; list: HomeEntity[] }) {
  return <div className="hm-tiles">{list.map((e) => <div key={keyOf(e)} className="hm-w"><Tile e={e} heat={heats(home, e)} /></div>)}</div>;
}

export function DeviceWidget({ home, e, size }: { home: Home; e: HomeEntity; size: WidgetSize }) {
  if (size === "s") return <Tile e={e} heat={heats(home, e)} />;
  return <WideTile e={e} big={size === "l"} zones={size === "l" ? zonesOf(home.entities, e) : undefined} />;
}

export function MusicWidget({ home, widget, size }: { home: Home; widget: Widget; size: WidgetSize }) {
  // One that's playing comes before the one picked, if that's silent.
  const kept = speakerFor(home, widget);
  const e = kept && kept.state !== "playing" ? (speakersOf(home).find((s) => s.state === "playing" && !s.grp && !follows(home, s)) ?? kept) : kept;
  return e ? <WideTile e={e} big={size === "l"} /> : null;
}

// ------------------------------------------------------------------ lights

const LAMP = { "--ib": kelvin(2700), "--ink": "#3E2A0C" } as CSSProperties;

function LightsBody({ n, any, online, onOpen }: { n: number; /** The home has lights at all. */ any: boolean; online: boolean; onOpen: () => void }) {
  const { allOff } = useDo();
  const words = n ? `${n} light${n === 1 ? "" : "s"} on` : any ? "Every light is off" : "No lights yet";
  return (
    <div className={cn("hm-tile side", n > 0 && "on", !online && "hm-dead")}>
      <button type="button" className="hm-hit" aria-label={`${words}. Open`} onClick={onOpen} />
      <div className="hm-lead"><span className={cn("hm-ic", n > 0 && "on")} style={n > 0 ? LAMP : undefined}><Lightbulb width={18} height={18} aria-hidden /></span><div className="hm-tx"><b>{words}</b><span>Whole home</span></div></div>
      {n > 0 && <div className="hm-ctl hm-up"><button type="button" className="hm-btn" onClick={(ev) => reachable({ online }, ev.currentTarget.closest(".hm-tile")) && allOff()}>All off</button></div>}
    </div>
  );
}
const Lights = still(LightsBody);
export function LightsWidget({ home, onOpen }: { home: Home; onOpen: () => void }) {
  const lights = home.entities.filter((e) => e.domain === "light");
  return <Lights n={lights.filter(isLightOn).length} any={lights.length > 0} online={home.entities.some((e) => e.online)} onOpen={onOpen} />;
}

// ------------------------------------------------------------------ scenes

const IN_A_ROW = 8;

/** One scene: a sweep while it's asked for, then a tick. */
export function SceneButton({ e, className }: { e: HomeEntity; className?: string }) {
  const { scene } = useDo();
  const [at, setAt] = useState<"" | "doing" | "done">("");
  const timer = useRef(0);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      window.clearTimeout(timer.current);
    };
  }, []);
  const Icon = sceneIcon(e.name);
  const run = async (el: Element) => {
    if (!reachable(e, el) || at === "doing") return;
    setAt(e.careful ? "" : "doing");
    const ok = await scene(e);
    if (!here.current) return;
    setAt(ok ? "done" : "");
    window.clearTimeout(timer.current);
    if (ok) timer.current = window.setTimeout(() => setAt(""), 1800);
  };
  return (
    <button type="button" className={cn("hm-scene", at, !e.online && "hm-dead", className)} aria-label={`${e.name}, scene`} disabled={e.online && isDead(e)} onClick={(ev) => void run(ev.currentTarget)}>
      {at === "done" ? <Check width={18} height={18} aria-hidden /> : <Icon width={18} height={18} aria-hidden />}
      <span>{e.name}</span>
    </button>
  );
}

export function ScenesWidget({ widget, list, onAll }: { widget: Widget; /** Its own, or the home's. */ list: HomeEntity[]; onAll: () => void }) {
  const own = (widget.items?.length ?? 0) > 0;
  const shown = own ? list : list.slice(0, IN_A_ROW);
  if (widget.size === "s" && own && list.length === 1) return <SceneButton e={list[0]} className="!h-full w-full !rounded-[20px]" />;
  const title = widget.title || "Scenes";
  return (
    <>
      {own && title !== "Scenes" && <div className="hm-head"><h3>{title}</h3></div>}
      <div className="hm-strip bleed" role="group" aria-label={title}>
        {shown.map((e) => <SceneButton key={keyOf(e)} e={e} />)}
        {shown.length < list.length && <button type="button" className="hm-scene" onClick={onAll}>All {list.length} scenes</button>}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ rooms

/** Every room that has no widget of its own; then what isn't in a room yet. */
export function RoomsWidget({ home, rooms, onSort }: { home: Home; rooms: { id: string; name: string; list: HomeEntity[] }[]; onSort: () => void }) {
  const real = rooms.filter((r) => r.id);
  const loose = rooms.find((r) => !r.id);
  return (
    <>
      {real.length > 0 && (
        <section aria-label="Rooms">
          <div className="hm-head"><h3>Rooms</h3></div>
          <div className="hm-tiles">{real.map((r) => <div key={r.id} className="hm-w room"><RoomCard {...cardOf(r.id, r.name, r.list, home.entities)} /></div>)}</div>
        </section>
      )}
      {loose && <div className={cn("empty:hidden", real.length > 0 && "mt-6")}><RoomFull home={home} {...loose} onSort={onSort} /></div>}
    </>
  );
}

/** A room with its devices on the page: large, or the ones not in a room yet. */
export function RoomFull({ home, id, name, list, onSort }: { home: Home; id: string; name: string; list: HomeEntity[]; onSort: () => void }) {
  const act = useDo();
  const tiles = list.filter((e) => isTile(e, home.entities)).sort(byKind);
  const scenes = list.filter(isScene).sort((a, b) => a.name.localeCompare(b.name));
  const readings = list.filter(isReading).sort(byReading);
  const lights = id ? tiles.filter((e) => e.domain === "light" && !isDead(e)) : [];
  const on = lights.some(isLightOn);
  const loose = id ? 0 : looseDevices(home.entities).length;
  // A bridge's own scenes with no room are in the row of scenes; here they'd be there twice.
  if (!id && tiles.length === 0 && readings.length === 0) return null;
  return (
    <section aria-label={name}>
      <div className="hm-head">
        {id ? <h3 className="min-w-0"><button type="button" className="hm-cut min-h-11 max-w-full rounded-lg" onClick={() => act.room(id)}>{name}</button></h3> : <h3>{name}</h3>}
        {lights.length > 1 && <Chip on={on} label={`All lights in ${name}`} icon={<Lightbulb width={16} height={16} aria-hidden />} onFlip={(el) => reachable(lights[0], el) && act.roomLights(id, !on)}>{on ? "On" : "Off"}</Chip>}
        {loose > 0 && home.can_manage && home.boxes.some((b) => b.ready) && <button type="button" className="hm-link" onClick={onSort}>Sort into rooms</button>}
      </div>
      <Tiles home={home} list={tiles} />
      {id && scenes.length > 0 && <div className="hm-strip bleed mt-3" role="group" aria-label={`${name} scenes`}>{scenes.map((e) => <SceneButton key={keyOf(e)} e={e} />)}</div>}
      <Readings list={readings} label={`${name} readings`} />
    </section>
  );
}

function Chip({ on, label, icon, onFlip, children }: { on: boolean; label: string; icon: ReactNode; onFlip: (el: Element) => void; children: ReactNode }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={cn("hm-chip", on && "!border-[var(--highlight)] bg-[var(--highlight-soft)]")} onClick={(e) => onFlip(e.currentTarget)}>{icon}{children}</button>;
}

/** Temperatures, doors, batteries: said, not switched. */
export function Readings({ list, label }: { list: HomeEntity[]; label: string }) {
  const { open } = useDo();
  if (list.length === 0) return null;
  return (
    <ul className="mt-3 flex flex-wrap gap-2" aria-label={label}>
      {list.map((e) => {
        const Icon = iconOf(e);
        return (
          <li key={keyOf(e)} className="max-w-full">
            <button type="button" className={cn("hm-chip max-w-full", !e.online && "hm-dead")} onClick={() => open(keyOf(e))}>
              <Icon width={16} height={16} aria-hidden /><span className="hm-cut font-normal text-[var(--text-muted)]">{e.name}</span><span>{says(e)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ------------------------------------------------------------------ a group picked by hand

/** What one switch for the group turns on and off: never anything that asks "are you sure?". */
export const groupSwitches = (list: HomeEntity[]) => list.filter((e) => tapSwitches(e) && !e.careful && !isDead(e) && e.online);

export function GroupWidget({ home, widget }: { home: Home; widget: Widget }) {
  const act = useDo();
  const list = itemsOf(home, widget);
  const able = groupSwitches(list);
  const on = able.some(lit);
  const title = widget.title || "Group";
  return (
    <section aria-label={title}>
      <div className="hm-head">
        <h3 className="hm-cut">{title}</h3>
        {able.length > 1 && <Chip on={on} label={`Everything in ${title}`} icon={<Power width={16} height={16} aria-hidden />} onFlip={(el) => reachable(able[0], el) && able.filter((e) => lit(e) === on).forEach((e) => act.flip(e))}>{on ? "On" : "Off"}</Chip>}
      </div>
      {list.length === 0 ? <p className="hm-muted">Nothing in here yet. Customise the page to choose its devices.</p> : <Tiles home={home} list={list} />}
    </section>
  );
}

// ------------------------------------------------------------------ gone

/** Its device (or room) left the home: say so, and offer to take the widget off. */
export function GoneWidget({ name, what, onRemove }: { name: string; what: "device" | "room" | "devices"; onRemove?: () => void }) {
  return (
    <div className="hm-tile !border-dashed">
      <div className="hm-tx"><b>{name}</b><span className="!whitespace-normal">{what === "devices" ? "No longer in this home" : `This ${what} is no longer in this home`}</span></div>
      {onRemove && <button type="button" className="hm-btn self-start" onClick={onRemove}>Take off</button>}
    </div>
  );
}
