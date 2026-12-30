import { Blinds, Fan, Minus, Plus, SkipForward, Sun, Volume2 } from "lucide-react";
import { createContext, useContext, type CSSProperties, type ReactNode } from "react";

import type { HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

import { reachable, useDo } from "../act";
import { still } from "../alike";
import { colourOf } from "../colour";
import { WarmthDots } from "../controls/light";
import { Art, playButton, PlayIcon } from "../controls/media";
import { Seg, Toggle } from "../controls/parts";
import { Eq, iconOf, Round } from "../icons";
import { can, canDim, isDead, isEntrance, isMoving, isTv, isZone, keyOf, lit, matters, shut, tapSwitches } from "../kinds";
import { pastKind } from "../past";
import { PastGraph, PastSum } from "../PastGraph";
import { Slider } from "../Slider";
import { reading } from "../state";
import { degrees, useTarget } from "../Target";
import { airWords, isReading, modeWord, stateWords } from "../words";

/**
 * One device as a card, at whatever size it was made: what it is and how it
 * is; then its main control; then, with more room still, the rest of them
 * and what it did today. Pressing it opens it; a switch or a slider on it
 * only does what it says. Nothing is ever unlocked or opened from here: that
 * is asked properly in its own window.
 */

/** What a card has inside its edges, for this many half rows. */
export const insideOf = (h: number) => h * 84 - 14 - 28;
export const GAP_IN = 12;

export const says = (e: HomeEntity) => (isReading(e) && !isDead(e) ? reading(e) : stateWords(e));

/** Says which room each device is in as well: where devices are picked, and two "Ceiling light"s lie side by side. */
export const Where = createContext<((e: HomeEntity) => string | undefined) | null>(null);

/** The card itself: pressed anywhere that isn't a control, it opens. */
export function Shell({ label, onOpen, on, away, className, style, children, ...rest }: { label: string; onOpen?: () => void; on?: boolean; away?: boolean; className?: string; style?: CSSProperties; children: ReactNode; "data-room"?: string }) {
  return (
    <div className={cn("hm-tile hm-card", on && "on", away && "hm-dead", className)} style={style} {...rest}>
      {onOpen && <button type="button" className="hm-hit" aria-label={`${label}. Open`} onClick={onOpen} />}
      {children}
    </div>
  );
}

/** Its picture, its name, how it is, and one control at the end. Narrow, the name goes under the picture. */
export function Head({ icon, name, line, end, narrow, top }: { icon: ReactNode; name: ReactNode; line?: ReactNode; end?: ReactNode; narrow?: boolean; /** Something comes under it. */ top?: boolean }) {
  const words = (
    <div className="hm-tx hm-grow">
      <b>{name}</b>
      {line && <span>{line}</span>}
    </div>
  );
  if (narrow)
    return (
      <>
        <div className="hm-row justify-between">
          {icon}
          {end && <span className="hm-up">{end}</span>}
        </div>
        <div className={top ? undefined : "mt-auto"}>{words}</div>
      </>
    );
  return (
    <div className="hm-row min-h-10">
      {icon}
      {words}
      {end && <span className="hm-up flex items-center">{end}</span>}
    </div>
  );
}

interface Block {
  key: string;
  /** How high it is; ``grows``: at least, and it takes what is left. */
  h: number;
  grows?: boolean;
  /** Not on a card narrower than this. */
  px?: number;
  draw: ReactNode;
}

/** As many of them as there is room for, the first ones first. */
export function room(blocks: (Block | false | null | undefined)[], px: number, left: number): Block[] {
  const out: Block[] = [];
  let had = left;
  for (const b of blocks) {
    if (!b || px < (b.px ?? 0) || b.h + GAP_IN > had) continue;
    out.push(b);
    had -= b.h + GAP_IN;
    if (b.grows) break;
  }
  return out;
}

interface Props {
  e: HomeEntity;
  /** An air con's zone: its unit is heating. */
  heat?: boolean;
  /** A ducted unit's zones. */
  zones?: HomeEntity[];
  /** The room it stands for, or is in. */
  room?: string;
  /** How wide it is, and how many half rows it is high. */
  px: number;
  h: number;
}

function Body(p: Props) {
  const { e } = p;
  if (e.domain === "sensor") return <Sensor {...p} />;
  if (e.domain === "media_player" && !isTv(e)) return <Sound {...p} />;
  return <Device {...p} />;
}
export const DeviceCard = still(Body);

const NARROW = 226;
/** The least a control needs. */
const CONTROL = 140;
/** Which room it is in, unless its name says that already. */
export const elsewhere = (e: HomeEntity, room: string | undefined) => (room && !e.name.toLowerCase().includes(room.toLowerCase()) ? room : "");
/** What the picture, the name and the state take. */
const headOf = (narrow: boolean) => (narrow ? 88 : 40);

function Device({ e, heat, zones = [], room: where, px, h }: Props) {
  const act = useDo();
  const inRoom = useContext(Where)?.(e) ?? where;
  const dead = e.online && isDead(e);
  const narrow = px < NARROW && h > 1;
  const open = () => act.open(keyOf(e));
  const go = (ev: { currentTarget: Element }) => reachable(e, ev.currentTarget.closest(".hm-tile"));
  const switches = tapSwitches(e) && !dead;
  const on = lit(e) && !dead;
  const x = e.x ?? {};
  const light = e.domain === "light";
  const cover = e.domain === "cover" && !isEntrance(e);
  const door = e.domain === "lock" || isEntrance(e);
  const air = e.domain === "climate" && !isZone(e);
  const words = says(e);
  const line = [dead && !matters(e) ? "Not answering" : words, elsewhere(e, inRoom)].filter(Boolean).join(", ");

  // ---- its main control
  const slides = !dead && ((light && canDim(e)) || (cover && typeof x.pos === "number" && can(e, "pos")) || (e.domain === "fan" && typeof x.pct === "number" && can(e, "speed")));
  const value = cover ? Math.round(x.pos ?? 0) : !on ? 0 : light ? (e.bri ?? 100) : Math.round(x.pct ?? 100);
  const SlideIcon = light ? Sun : cover ? Blinds : Fan;
  const slider = slides && {
    key: "slide",
    h: 48,
    px: CONTROL,
    draw: (
      <Slider
        label={light ? `Brightness, ${e.name}` : cover ? `How far open, ${e.name}` : `Speed, ${e.name}`}
        text=""
        value={value}
        colour={light ? `color-mix(in srgb, ${colourOf(e)} 72%, transparent)` : undefined}
        icon={<SlideIcon className="h-[18px] w-[18px]" aria-hidden />}
        disabled={!e.online}
        onSet={(v) => (light ? act.dim(e, v) : void act.send(e, cover ? "position" : "speed", v))}
      />
    ),
  };
  const isOpen = shut(e) === false;
  const lock = e.domain === "lock";
  const verb = isOpen ? (lock ? "Lock" : "Close") : lock ? "Unlock…" : "Open…";
  const press = door && !dead && (
    <button type="button" className={cn("hm-btn", h > 1 && !narrow && "w-full")} disabled={isMoving(e)} aria-label={`${verb}, ${e.name}`} onClick={(ev) => (isOpen ? go(ev) && void act.send(e, lock ? "lock" : "close") : open())}>
      {verb}
    </button>
  );
  const clean = e.domain === "vacuum" && !dead && (e.state === "cleaning" ? can(e, "dock") && (["dock", "Send home"] as const) : can(e, "start") && (["start", e.state === "paused" ? "Carry on" : "Start cleaning"] as const));
  const modes = air ? (x.modes ?? []).filter((m) => m !== "off").slice(0, px < 340 ? 3 : 4) : [];
  const shownZones = zones.slice(0, h > 4 ? 12 : h > 3 ? 8 : 4);

  const blocks = room(
    [
      slider,
      air && !dead && { key: "deg", h: 44, px: CONTROL, draw: hasDegrees(e) ? <Degrees e={e} tight={narrow} /> : <button type="button" className="hm-btn w-full" aria-label={`Turn ${on ? "off" : "on"} ${e.name}`} onClick={(ev) => go(ev) && void act.send(e, on ? "turn_off" : "turn_on")}>Turn {on ? "off" : "on"}</button> },
      press && h > 1 && { key: "door", h: 44, px: CONTROL, draw: press },
      clean && { key: "clean", h: 44, px: CONTROL, draw: <button type="button" className="hm-btn w-full" onClick={(ev) => go(ev) && void act.send(e, clean[0])}>{clean[1]}</button> },
      e.domain === "media_player" && on && typeof x.vol === "number" && can(e, "vol") && { key: "vol", h: 48, px: CONTROL, draw: <Volume e={e} /> },
      zones.length > 0 && { key: "zones", h: Math.ceil(shownZones.length / 2) * 50 - 6, px: 300, draw: <div className="grid grid-cols-2 gap-1.5">{shownZones.map((z) => <Zone key={z.id} z={z} />)}</div> },
      modes.length > 0 && !dead && { key: "modes", h: 50, px: 260, draw: <Seg label={`${e.name}, mode`} options={[...modes, "off"].map((m) => ({ value: m, label: modeWord(m) }))} value={e.state} onPick={(m) => reachable(e) && void act.send(e, m === "off" ? "turn_off" : "mode", m === "off" ? undefined : m)} /> },
      light && !dead && { key: "warm", h: 44, px: 250, draw: <WarmthDots e={e} dead={!e.online} go={(a, v) => void act.send(e, a, v)} /> },
      pastKind(e) === "line" && { key: "past", h: 110, grows: true, px: CONTROL, draw: <PastGraph e={e} onOpen={open} className="flex-1" /> },
      pastKind(e) === "steps" && { key: "past", h: 66, grows: true, px: CONTROL, draw: <PastGraph e={e} onOpen={open} className="max-h-[132px] flex-1" /> },
    ].filter((b) => !(b && b.key === "warm" && !WarmthDots.has(e))),
    px,
    insideOf(h) - headOf(narrow),
  );
  const end = switches ? (
    <Toggle on={on} label={e.name} onFlip={() => reachable(e) && act.flip(e)} />
  ) : h === 1 && air && hasDegrees(e) && px > 330 ? (
    <Degrees e={e} small />
  ) : narrow && h === 2 && air && hasDegrees(e) ? (
    <span className="pointer-events-none text-[24px] font-medium tracking-tight">{degrees(x.target as number)}°</span>
  ) : h === 1 && press && px > 330 ? (
    press
  ) : null;
  return (
    <Shell label={`${e.name}, ${words}`} onOpen={open} on={on} away={!e.online}>
      <Head narrow={narrow} top={blocks.length > 0} icon={<Round e={e} heat={heat} />} name={e.name} line={<>{air && !dead ? [airWords(e), typeof x.cur === "number" ? `${degrees(x.cur)}° now` : ""].filter(Boolean).join(", ") : line}</>} end={end} />
      {blocks.map((b) => (
        <div key={b.key} className={cn(b.key !== "past" && "hm-up", b.grows ? "flex min-h-0 flex-1 flex-col justify-end" : "mt-auto")}>
          {b.draw}
        </div>
      ))}
    </Shell>
  );
}

// ------------------------------------------------------------------ air

const hasDegrees = (e: HomeEntity) => e.state !== "off" && e.state !== "fan_only" && typeof e.x?.target === "number" && can(e, "temp");

function Degrees({ e, small, tight }: { e: HomeEntity; small?: boolean; tight?: boolean }) {
  const { send } = useDo();
  const { shown, nudge } = useTarget(e, (v) => void send(e, "temperature", v));
  if (typeof shown !== "number") return null;
  const press = (dir: 1 | -1) => (ev: { currentTarget: Element }) => reachable(e, ev.currentTarget.closest(".hm-tile")) && nudge(dir);
  return (
    <div className={cn("hm-ctl", !small && "w-full justify-between")}>
      <button type="button" className="hm-rb" aria-label="Cooler" onClick={press(-1)}><Minus className="h-[18px] w-[18px]" aria-hidden /></button>
      <span className="hm-deg" style={small || tight ? { fontSize: 22, minWidth: tight ? 52 : 62 } : undefined} aria-live="polite">{degrees(shown)}°</span>
      <button type="button" className="hm-rb" aria-label="Warmer" onClick={press(1)}><Plus className="h-[18px] w-[18px]" aria-hidden /></button>
    </div>
  );
}

function Zone({ z }: { z: HomeEntity }) {
  const act = useDo();
  const on = lit(z) && !isDead(z);
  return (
    <button type="button" className="hm-zone" role="switch" aria-checked={on} aria-label={`${z.name} zone`} disabled={z.online && isDead(z)} onClick={(ev) => reachable(z, ev.currentTarget.closest(".hm-tile")) && act.flip(z)}>
      <span className="hm-cut hm-grow text-left">{z.name}</span>
      <span className="hm-num">{isDead(z) ? "" : on ? (typeof z.x?.target === "number" ? `${degrees(z.x.target)}°` : "On") : "Off"}</span>
    </button>
  );
}

// ------------------------------------------------------------------ what plays

function Volume({ e }: { e: HomeEntity }) {
  const { send } = useDo();
  return <Slider label={`Volume, ${e.name}`} text="" value={e.x?.vol ?? 0} icon={<Volume2 className="h-[18px] w-[18px]" aria-hidden />} disabled={!e.online} onSet={(v) => void send(e, "volume", v)} />;
}

function Sound({ e, px, h }: Props) {
  const { send, open, homeId } = useDo();
  const inRoom = useContext(Where)?.(e);
  const x = e.x ?? {};
  const button = playButton(e);
  const playing = e.state === "playing";
  const showing = !e.asleep && !["off", "standby"].includes(e.state) && !!x.title;
  const go = (action: "play" | "pause" | "stop" | "next") => (ev: { currentTarget: Element }) => reachable(e, ev.currentTarget.closest(".hm-tile")) && void send(e, action);
  const play = button && !e.asleep && <button type="button" className="hm-rb" aria-label={`${button.words}, ${e.name}`} onClick={go(button.action)}><PlayIcon e={e} className="h-[18px] w-[18px]" /></button>;
  const next = !e.asleep && Array.isArray(x.can) && can(e, "next") && <button type="button" className="hm-rb plain" aria-label={`Next, ${e.name}`} onClick={go("next")}><SkipForward className="h-[18px] w-[18px]" aria-hidden /></button>;
  const label = `${e.name}, ${stateWords(e)}`;
  const line = <>{playing && <Eq />}{showing ? [x.title, x.artist].filter(Boolean).join(", ") : [stateWords(e), elsewhere(e, inRoom)].filter(Boolean).join(", ")}</>;
  const past = { key: "past", h: 66, grows: true, px: CONTROL, draw: <PastGraph e={e} onOpen={() => open(keyOf(e))} className="max-h-[132px] flex-1" /> };
  const vol = !e.asleep && typeof x.vol === "number" && can(e, "vol") && { key: "vol", h: 48, px: CONTROL, draw: <Volume e={e} /> };
  // Without a picture of it, a card like any other.
  if (!showing || px < NARROW || h === 1) {
    const narrow = px < NARROW && h > 1;
    const blocks = room([vol, past], px, insideOf(h) - headOf(narrow));
    return (
      <Shell label={label} onOpen={() => open(keyOf(e))} on={playing} away={!e.online}>
        <Head narrow={narrow} top={blocks.length > 0} icon={<Round e={e} />} name={e.name} line={line} end={play} />
        {blocks.map((b) => <div key={b.key} className={cn(b.key !== "past" && "hm-up", b.grows ? "flex min-h-0 flex-1 flex-col justify-end" : "mt-auto")}>{b.draw}</div>)}
      </Shell>
    );
  }
  const art = Math.min(h > 2 ? insideOf(h) - 60 : 126, px < 330 ? 104 : px * 0.5);
  return (
    <Shell label={label} onOpen={() => open(keyOf(e))} on={playing} away={!e.online}>
      <div className="flex min-h-0 flex-1 gap-3.5">
        <Art homeId={homeId} e={e} size={Math.max(72, art)} />
        <div className="flex min-w-0 flex-1 flex-col justify-between gap-1">
          <div className="hm-tx">
            <b>{x.title}</b>
            {x.artist && <span>{x.artist}</span>}
            <span className="mt-1">{playing && <Eq />}{e.name}</span>
          </div>
          <div className="hm-ctl hm-up">{play}{next}</div>
        </div>
      </div>
      {h > 2 && vol && <div className="hm-up">{vol.draw}</div>}
    </Shell>
  );
}

// ------------------------------------------------------------------ what is measured

function Sensor({ e, room: where, px, h }: Props) {
  const { open } = useDo();
  const inRoom = useContext(Where)?.(e) ?? where;
  const go = () => open(keyOf(e));
  const kind = pastKind(e);
  const dead = isDead(e) || e.state === "unknown" || e.state === "";
  const words = says(e);
  const Icon = iconOf(e);
  const label = `${e.name}, ${words}`;
  const place = elsewhere(e, inRoom);
  if (h === 1 || dead || kind === null) {
    const narrow = px < NARROW && h > 1;
    return (
      <Shell label={label} onOpen={go} away={!e.online}>
        <Head narrow={narrow} icon={<Round e={e} />} name={e.name} line={dead || narrow || h > 1 ? [words, place].filter(Boolean).join(", ") : kind === "bars" ? "Last 24 hours" : place} end={h === 1 && !dead ? <span className="pointer-events-none text-[21px] font-medium tracking-tight">{kind === "bars" ? <PastSum e={e} /> : words}</span> : undefined} />
      </Shell>
    );
  }
  const cap = (
    <div className="hm-cap">
      <Icon width={16} height={16} aria-hidden />
      <b className="hm-cut">{e.name}</b>
      {place && px > 300 && <span className="hm-cut">{place}</span>}
    </div>
  );
  const meter = kind === "bars";
  const number = (
    <p className={cn("hm-big", !meter && words.length > 8 && "long", h > 2 && "end")}>
      {meter ? <PastSum e={e} /> : words}
      {meter && <small>last 24 hours</small>}
    </p>
  );
  if (h === 2)
    return (
      <Shell label={label} onOpen={go} away={!e.online}>
        {cap}
        {px < NARROW ? (
          <>
            {number}
            <PastGraph e={e} size="mini" className="min-h-0 flex-1" />
          </>
        ) : (
          <div className="mt-auto flex min-h-0 flex-1 items-end gap-5">
            {number}
            <PastGraph e={e} size="mini" className="h-[62px] min-w-0 flex-1" />
          </div>
        )}
      </Shell>
    );
  return (
    <Shell label={label} onOpen={go} away={!e.online}>
      <div className={cn(px > 300 ? "flex items-start justify-between gap-3" : "contents")}>
        {cap}
        {number}
      </div>
      <PastGraph e={e} size={h > 5 && px > 520 ? "full" : "card"} onOpen={go} className="min-h-0 flex-1" />
    </Shell>
  );
}
