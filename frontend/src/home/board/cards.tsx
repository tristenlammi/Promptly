import { Battery, BatteryLow, Check, Lightbulb, Music, Sparkles, Workflow } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import type { Home, HomeEntity } from "@/api/home";
import type { Room } from "@/components/board/Board";
import { cn } from "@/utils/cn";

import { reachable, useDo } from "../act";
import type { Automations } from "../automations/useAutomations";
import { useAutomations } from "../automations/useAutomations";
import { AutomationLine } from "../automations/AutomationRow";
import { kelvin } from "../colour";
import { Toggle } from "../controls/parts";
import { sceneIcon } from "../icons";
import { byKind, isDead, isLightOn, isTv, isZone, keyOf, lit, tapSwitches, unitOf, zonesOf } from "../kinds";
import { countedLights, doorsOf, lockedUp, LOW } from "../state";
import { DeviceCard, Head, insideOf, Shell } from "./DeviceCard";
import { batteriesIn, find, gone, itemsOf, nameOf, roomsOf, scenesIn, speakerFor, speakersOf, type Widget } from "./layout";
import { Fitted, leftOver, Lines } from "./Lines";
import { linesOf, RoomCard } from "./RoomCard";
import { limitsOf, LINE, startOf } from "./sizes";

/**
 * A home's cards, on its own page and on Today: the same ones. Each draws
 * what its size has room for, and only from the home's devices as they are
 * already here, so it can show nothing that isn't in this home.
 */

type Size = Pick<Room, "px" | "h">;

export function HomeCard({ home, w, size, onRemove }: { home: Home; w: Widget; size: Size; /** Its device has left: this takes it off. */ onRemove?: () => void }) {
  const act = useDo();
  if (gone(home, w)) return <Gone name={nameOf(home, w)} what={w.type === "room" ? "room" : w.type === "group" || w.type === "scenes" ? "devices" : "device"} onRemove={onRemove} />;
  const { px, h } = size;
  switch (w.type) {
    case "device": {
      const e = find(home, w.key);
      if (!e) return null;
      const area = home.areas.find((a) => a.id === e.area)?.name;
      return <DeviceCard e={e} heat={isZone(e) ? unitOf(home.entities, e)?.state === "heat" : undefined} zones={zonesOf(home.entities, e)} room={area} px={px} h={h} />;
    }
    case "room": {
      const r = roomsOf(home).find((x) => x.id === (w.area ?? ""));
      return <RoomCard home={home} id={w.area ?? ""} name={nameOf(home, w)} list={r?.list ?? []} px={px} h={h} />;
    }
    case "scenes":
      return <Scenes list={w.items?.length ? itemsOf(home, w) : scenesIn(home)} title={nameOf(home, w)} px={px} h={h} onAll={() => act.sheet("scenes")} />;
    case "group":
      return <Group home={home} w={w} px={px} h={h} />;
    case "music": {
      const e = speakerFor(home, w);
      if (e) return <DeviceCard e={e} px={px} h={h} />;
      // Several speakers, all quiet, and none of them picked.
      return (
        <Shell label="Music: nothing playing" onOpen={() => act.sheet("playing")}>
          <Cap icon={<Music width={16} height={16} aria-hidden />} title="Music" end="Nothing playing" />
          <Lines home={home} list={speakersOf(home).filter((s) => !s.asleep && !s.grp)} px={px} high={insideOf(h) - 28} />
        </Shell>
      );
    }
    case "lights":
      return <Lights home={home} px={px} h={h} />;
    case "doors": {
      const doors = doorsOf(home);
      const up = lockedUp(doors);
      return (
        <Shell label={`Doors and locks${up ? `: ${up.words}` : ""}`} onOpen={() => act.sheet("doors")} away={!doors.some((e) => e.online)}>
          <Cap title="Doors and locks" end={leftOver(doors.length, px, insideOf(h) - 28)} />
          {doors.length > 0 ? <Lines home={home} list={doors} px={px} high={insideOf(h) - 28} /> : <p className="hm-muted text-[13px]">No locks or doors in this home.</p>}
        </Shell>
      );
    }
    case "batteries": {
      const list = batteriesIn(home);
      return (
        <Shell label="Batteries" onOpen={() => act.sheet("batteries")}>
          <Cap title="Batteries" end={leftOver(list.length, px, insideOf(h) - 28) ?? (list.length > 0 && !list.some((b) => b.left !== null && b.left < LOW) ? "All fine" : undefined)} />
          {list.length > 0 ? <Fitted list={list} px={px} high={insideOf(h) - 28} draw={(b) => <BatteryLine key={keyOf(b.e)} e={b.e} left={b.left} />} /> : <p className="hm-muted text-[13px]">Nothing here runs on a battery that says how full it is.</p>}
        </Shell>
      );
    }
    case "automations":
      return <AutomationsCard home={home} px={px} h={h} />;
    default:
      return null;
  }
}

/** Its size as it comes, from what it has to show; and how small and large it can be. */
export function sizeFor(home: Home, w: Widget, autos?: Automations) {
  let n: number | undefined;
  if (w.type === "room") {
    const list = roomsOf(home).find((r) => r.id === (w.area ?? ""))?.list ?? [];
    n = linesOf(home, w.area ?? "", list).length;
  } else if (w.type === "group") n = itemsOf(home, w).length;
  else if (w.type === "scenes") n = w.items?.length || scenesIn(home).length;
  else if (w.type === "doors") n = doorsOf(home).length;
  else if (w.type === "batteries") n = batteriesIn(home).length;
  else if (w.type === "automations") n = Math.max(2, autos?.list.length ?? 0);
  const limits = limitsOf(w);
  // Not higher than there is something to put in it.
  const e = w.type === "device" ? find(home, w.key) : null;
  const rows = (extra = 0) => Math.ceil(((n ?? 1) * LINE + 70 + extra) / 84);
  const most = w.type === "automations" && !autos?.list.length ? 2 : ["group", "doors", "batteries", "automations"].includes(w.type) ? rows() : w.type === "scenes" ? Math.ceil((Math.ceil((n ?? 1) / 2) * 64 + 70) / 84) : w.type === "room" ? rows(124) : e && isTv(e) ? 3 : 99;
  return { ...startOf(w, n), limits: { ...limits, mostH: Math.max(2, Math.min(limits.mostH ?? 10, most)) } };
}

export function Cap({ icon, title, end }: { icon?: ReactNode; title: string; end?: ReactNode }) {
  return (
    <div className="hm-cap">
      {icon}
      <b className="hm-cut">{title}</b>
      {end && <span className="ml-auto shrink-0">{end}</span>}
    </div>
  );
}

// ------------------------------------------------------------------ lights

const LAMP = { "--ib": kelvin(2700), "--ink": "#3E2A0C" } as CSSProperties;

function Lights({ home, px, h }: { home: Home } & Size) {
  const act = useDo();
  const lights = countedLights(home);
  const on = lights.filter((e) => isLightOn(e) && e.online).sort(byKind);
  const online = home.boxes.some((b) => b.online);
  const words = on.length ? `${on.length} light${on.length === 1 ? "" : "s"} on` : lights.length ? "Every light is off" : "No lights yet";
  const off = <button type="button" className="hm-btn hm-up w-full" onClick={(ev) => reachable({ online }, ev.currentTarget.closest(".hm-tile")) && act.allOff()}>All off</button>;
  const rooms = new Map(home.areas.map((a) => [a.id, a.name]));
  const where = [...new Set(on.map((e) => (e.area && rooms.get(e.area)) || ""))].filter(Boolean);
  return (
    <Shell label={words} onOpen={() => act.sheet("lights")} on={on.length > 0} away={!online}>
      <Head icon={<span className={cn("hm-ic", on.length > 0 && "on")} style={on.length > 0 ? LAMP : undefined}><Lightbulb width={18} height={18} aria-hidden /></span>} name={words} line={on.length > 0 && where.length > 0 ? where.join(", ") : "Whole home"} />
      {h > 2 && on.length > 0 && <Lines home={home} list={on} px={px} high={insideOf(h) - 40 - 56 - 12} />}
      {on.length > 0 && <div className="mt-auto">{off}</div>}
    </Shell>
  );
}

// ------------------------------------------------------------------ scenes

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
      <span className="hm-cut">{e.name}</span>
    </button>
  );
}

function Scenes({ list, title, px, h, onAll }: { list: HomeEntity[]; title: string; onAll: () => void } & Size) {
  if (list.length === 0) return <Shell label="Scenes"><Cap icon={<Sparkles width={16} height={16} aria-hidden />} title={title} /><p className="hm-muted text-[13px]">No scenes yet. The ones you make in Home Assistant come here.</p></Shell>;
  if (list.length === 1 && h < 3 && px < 520) return <SceneButton e={list[0]} className="big" />;
  const bare = h === 1;
  const across = Math.max(1, Math.min(list.length, Math.floor((px - 28 + 8) / 148)));
  const down = bare ? 1 : Math.max(1, Math.floor((insideOf(h) - 32 + 6) / 48));
  const slots = across * down;
  const shown = list.length > slots ? list.slice(0, slots - 1) : list;
  // Wide enough for all of them in fewer lines: then they are as wide as that makes them.
  const buttons = (
    <div className="hm-scenes hm-up" role="group" aria-label={title} style={{ gridTemplateColumns: `repeat(${across}, minmax(0, 1fr))` }}>
      {shown.map((e) => <SceneButton key={keyOf(e)} e={e} />)}
      {shown.length < list.length && <button type="button" className="hm-scene" onClick={onAll}><span className="hm-cut">All {list.length}</span></button>}
    </div>
  );
  return (
    <Shell label={title} onOpen={list.length > 1 ? onAll : undefined} className="!gap-2">
      {!bare && <Cap title={title} />}
      {buttons}
    </Shell>
  );
}

// ------------------------------------------------------------------ a group picked by hand

/** What one switch for the group turns on and off: never anything that asks "are you sure?". */
export const groupSwitches = (list: HomeEntity[]) => list.filter((e) => tapSwitches(e) && !e.careful && !isDead(e) && e.online);

function Group({ home, w, px, h }: { home: Home; w: Widget } & Size) {
  const act = useDo();
  const list = itemsOf(home, w);
  const able = groupSwitches(list);
  const on = able.some(lit);
  const title = nameOf(home, w);
  return (
    <Shell label={title} onOpen={() => act.group(w)} on={on}>
      <div className="hm-cap">
        <b className="hm-cut">{title}</b>
        {px >= 226 && <span className="shrink-0">{leftOver(list.length, px, insideOf(h) - 30)}</span>}
        {able.length > 1 && <span className="hm-up -my-2 ml-auto flex"><Toggle on={on} label={`Everything in ${title}`} onFlip={() => reachable(able[0]) && able.filter((e) => lit(e) === on).forEach((e) => act.flip(e))} /></span>}
      </div>
      {list.length === 0 ? <p className="hm-muted text-[13px]">Nothing in here yet. Customise the page to choose its devices.</p> : <Lines home={home} list={list} px={px} high={insideOf(h) - 30} />}
    </Shell>
  );
}

// ------------------------------------------------------------------ batteries, automations

export function BatteryLine({ e, left }: { e: HomeEntity; left: number | null }) {
  const { open } = useDo();
  const low = left !== null && left < LOW;
  const name = e.name.replace(/\s*battery( level)?$/i, "") || e.name;
  const says = e.domain === "binary_sensor" ? (low ? "Low" : "Fine") : `${left}%`;
  const Icon = low ? BatteryLow : Battery;
  return (
    <div className="hm-line">
      <span className={cn("hm-ic", low && "warn")}><Icon width={15} height={15} aria-hidden /></span>
      <button type="button" className="hm-line-open" aria-label={`${name}, battery ${says}. Open`} onClick={() => open(keyOf(e))}>
        <span className="hm-cut hm-grow">{name}</span>
        {e.domain === "sensor" && <span aria-hidden className="hm-level"><i style={{ width: `${left}%` }} data-low={low || undefined} /></span>}
        <span className="hm-line-says hm-num">{says}</span>
      </button>
    </div>
  );
}

function AutomationsCard({ home, px, h }: { home: Home } & Size) {
  const act = useDo();
  const it = useAutomations(home);
  const open = () => act.sheet("automations");
  // The ones that can run first; the rest are a tap away.
  const list = [...it.list].sort((a, b) => Number(b.enabled && b.steps > 0) - Number(a.enabled && a.steps > 0));
  return (
    <Shell label="Automations" onOpen={open}>
      <Cap icon={list.length ? undefined : <Workflow width={16} height={16} aria-hidden />} title="Automations" end={leftOver(list.length, px, insideOf(h) - 28)} />
      {list.length > 0 ? (
        <Fitted list={list} px={px} high={insideOf(h) - 28} draw={(a) => <AutomationLine key={a.id} a={a} busy={it.busy === a.id} onRun={(el) => it.run(a, el)} />} />
      ) : (
        it.ready && (
          <>
            <p className="hm-muted line-clamp-2 text-[13px]">Say “movie time” and the lights go down.</p>
            {it.canEdit && <div className="mt-auto"><button type="button" className="hm-btn hm-up" onClick={open}>Make one</button></div>}
          </>
        )
      )}
    </Shell>
  );
}

// ------------------------------------------------------------------ gone

/** Its device (or room) left the home: say so, and offer to take the card off. */
function Gone({ name, what, onRemove }: { name: string; what: "device" | "room" | "devices"; onRemove?: () => void }) {
  return (
    <div className="hm-tile hm-card !border-dashed">
      <div className="hm-tx"><b>{name}</b><span className="!whitespace-normal">{what === "devices" ? "No longer in this home" : `This ${what} is no longer in this home`}</span></div>
      {onRemove && <button type="button" className="hm-btn hm-up mt-auto self-start !min-h-10" onClick={onRemove}>Take off</button>}
    </div>
  );
}
