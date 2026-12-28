import { Blinds, Fan, Minus, Plus, SkipForward, Sun, Volume2 } from "lucide-react";
import type { ReactNode } from "react";

import type { HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

import { reachable, useDo } from "../act";
import { still } from "../alike";
import { colourOf } from "../colour";
import { Art, playButton, PlayIcon } from "../controls/media";
import { Seg } from "../controls/parts";
import { Eq, Round } from "../icons";
import { can, isDead, isMoving, lit, shut } from "../kinds";
import { Slider } from "../Slider";
import { degrees, useTarget } from "../Target";
import { airWords, modeWord, stateWords } from "../words";
import { Tile, useTile } from "./Tile";
import { wideKind } from "./wide";

/** A device at twice the width, with its main control on it: a light's brightness, an air con's temperature, what a speaker plays. */

function WideBody({ e, zones, big }: { e: HomeEntity; /** A ducted unit's zones, for the big one. */ zones?: HomeEntity[]; big?: boolean }) {
  const kind = wideKind(e);
  if (kind === null || (e.online && isDead(e))) return <Tile e={e} />;
  if (kind === "air") return big ? <BigAir e={e} zones={zones ?? []} /> : <WideAir e={e} />;
  if (kind === "sound") return <Sound e={e} big={big} />;
  if (kind === "door") return <Door e={e} />;
  return <Slides e={e} />;
}
export const WideTile = still(WideBody);

function Shell({ e, className, label, children }: { e: HomeEntity; className?: string; label: string; children: ReactNode }) {
  const { open } = useDo();
  return (
    <div className={cn("hm-tile", lit(e) && !isDead(e) && "on", !e.online && "hm-dead", className)}>
      <button type="button" className="hm-hit" aria-label={`${label}. Open`} onClick={() => open(`${e.box_id}/${e.id}`)} />
      {children}
    </div>
  );
}

function Degrees({ e, small }: { e: HomeEntity; small?: boolean }) {
  const { send } = useDo();
  const { shown, nudge } = useTarget(e, (v) => void send(e, "temperature", v));
  if (typeof shown !== "number") return null;
  const press = (dir: 1 | -1) => (ev: { currentTarget: Element }) => reachable(e, ev.currentTarget.closest(".hm-tile")) && nudge(dir);
  return (
    <div className="hm-ctl hm-up">
      <button type="button" className="hm-rb" aria-label="Cooler" onClick={press(-1)}><Minus className="h-[18px] w-[18px]" aria-hidden /></button>
      <span className="hm-deg" style={small ? { fontSize: 22, minWidth: 62 } : undefined} aria-live="polite">{degrees(shown)}°</span>
      <button type="button" className="hm-rb" aria-label="Warmer" onClick={press(1)}><Plus className="h-[18px] w-[18px]" aria-hidden /></button>
    </div>
  );
}

const hasDegrees = (e: HomeEntity) => e.state !== "off" && e.state !== "fan_only" && typeof e.x?.target === "number" && can(e, "temp");

function WideAir({ e }: { e: HomeEntity }) {
  const { send } = useDo();
  const on = lit(e);
  const now = typeof e.x?.cur === "number" ? `${degrees(e.x.cur)}° now` : "";
  return (
    <Shell e={e} className="side" label={`${e.name}, ${stateWords(e)}`}>
      <div className="hm-lead"><Round e={e} /><div className="hm-tx"><b>{e.name}</b><span>{[airWords(e), now].filter(Boolean).join(", ")}</span></div></div>
      {hasDegrees(e) ? (
        <Degrees e={e} />
      ) : (
        <div className="hm-ctl hm-up"><button type="button" className="hm-btn" aria-label={`Turn ${on ? "off" : "on"} ${e.name}`} onClick={(ev) => reachable(e, ev.currentTarget.closest(".hm-tile")) && void send(e, on ? "turn_off" : "turn_on")}>Turn {on ? "off" : "on"}</button></div>
      )}
    </Shell>
  );
}

const ROOM_FOR = 6; // zones, in the big one

function BigAir({ e, zones }: { e: HomeEntity; zones: HomeEntity[] }) {
  const act = useDo();
  const now = typeof e.x?.cur === "number" ? `${degrees(e.x.cur)}° now` : "";
  const shown = zones.length > ROOM_FOR ? zones.slice(0, ROOM_FOR - 1) : zones;
  const modes = (e.x?.modes ?? []).filter((m) => m !== "off").slice(0, 4);
  return (
    <Shell e={e} label={`${e.name}, ${stateWords(e)}`}>
      <div className="hm-row min-h-11">
        <span className="pointer-events-none"><Round e={e} /></span>
        <div className="hm-tx hm-grow"><b>{e.name}</b><span>{[airWords(e), now].filter(Boolean).join(", ")}</span></div>
        {hasDegrees(e) && <Degrees e={e} small />}
      </div>
      {zones.length > 0 ? (
        <div className="hm-up grid grid-cols-2 gap-1.5">
          {shown.map((z) => {
            const on = lit(z) && !isDead(z);
            const says = isDead(z) ? "" : on ? (typeof z.x?.target === "number" ? `${degrees(z.x.target)}°` : "On") : "Off";
            return (
              <button key={z.id} type="button" className="hm-zone" role="switch" aria-checked={on} aria-label={`${z.name} zone`} disabled={z.online && isDead(z)} onClick={(ev) => reachable(z, ev.currentTarget.closest(".hm-tile")) && act.flip(z)}>
                <span className="hm-cut hm-grow text-left">{z.name}</span><span className="hm-num">{says}</span>
              </button>
            );
          })}
          {zones.length > ROOM_FOR && <button type="button" className="hm-zone justify-center" onClick={() => act.open(`${e.box_id}/${e.id}`)}>{zones.length - shown.length} more</button>}
        </div>
      ) : modes.length > 0 ? (
        <div className="hm-up"><Seg label={`${e.name}, mode`} options={[...modes, "off"].map((m) => ({ value: m, label: modeWord(m) }))} value={e.state} onPick={(m) => reachable(e) && void act.send(e, m === "off" ? "turn_off" : "mode", m === "off" ? undefined : m)} /></div>
      ) : null}
    </Shell>
  );
}

function Sound({ e, big }: { e: HomeEntity; big?: boolean }) {
  const { send, homeId } = useDo();
  const x = e.x ?? {};
  const button = playButton(e);
  const showing = !["off", "standby"].includes(e.state) && !!x.title;
  const playing = e.state === "playing";
  const go = (action: "play" | "pause" | "stop" | "next") => (ev: { currentTarget: Element }) => reachable(e, ev.currentTarget.closest(".hm-tile")) && void send(e, action);
  const words = (
    <div className="hm-tx">
      <b>{showing ? x.title : "Nothing playing"}</b>
      {showing && x.artist && <span>{x.artist}</span>}
      <span className={cn(big && "mt-2")}>{playing && <Eq />}{e.name}</span>
    </div>
  );
  const buttons = (
    <>
      {button && <button type="button" className="hm-rb" aria-label={`${button.words}, ${e.name}`} onClick={go(button.action)}><PlayIcon e={e} className="h-[18px] w-[18px]" /></button>}
      {Array.isArray(x.can) && can(e, "next") && <button type="button" className={cn("hm-rb", !big && "plain -ml-1")} aria-label={`Next, ${e.name}`} onClick={go("next")}><SkipForward className="h-[18px] w-[18px]" aria-hidden /></button>}
    </>
  );
  if (!big) {
    return (
      <Shell e={e} className="side" label={`${e.name}, ${stateWords(e)}`}>
        <span className="pointer-events-none flex items-center"><Art homeId={homeId} e={e} size={86} /></span>
        <div className="hm-lead !justify-center">{words}</div>
        <div className="hm-ctl hm-up">{buttons}</div>
      </Shell>
    );
  }
  return (
    <Shell e={e} label={`${e.name}, ${stateWords(e)}`}>
      <div className="pointer-events-none flex items-start gap-3"><Art homeId={homeId} e={e} size={112} /><div className="hm-grow pt-1">{words}</div></div>
      <div className="hm-row hm-up !gap-1.5">
        {buttons}
        {typeof x.vol === "number" && can(e, "vol") && <div className="hm-grow"><Slider label={`Volume, ${e.name}`} text="" value={x.vol} icon={<Volume2 className="h-[18px] w-[18px]" aria-hidden />} disabled={!e.online} onSet={(v) => void send(e, "volume", v)} /></div>}
      </div>
    </Shell>
  );
}

/** Shut in a tap; to let someone in, it opens its sheet, where that's asked properly. */
function Door({ e }: { e: HomeEntity }) {
  const { send, open } = useDo();
  const lock = e.domain === "lock";
  const isOpen = shut(e) === false;
  const words = isOpen ? (lock ? "Lock" : "Close") : lock ? "Unlock…" : "Open…";
  return (
    <Shell e={e} className="side" label={`${e.name}, ${stateWords(e)}`}>
      <div className="hm-lead"><Round e={e} /><div className="hm-tx"><b>{e.name}</b><span>{stateWords(e)}</span></div></div>
      <div className="hm-ctl hm-up">
        <button type="button" className="hm-btn" disabled={isMoving(e)} aria-label={`${words}, ${e.name}`} onClick={(ev) => (isOpen ? reachable(e, ev.currentTarget.closest(".hm-tile")) && void send(e, lock ? "lock" : "close") : open(`${e.box_id}/${e.id}`))}>{words}</button>
      </div>
    </Shell>
  );
}

function Slides({ e }: { e: HomeEntity }) {
  const act = useDo();
  const { el, press, switches } = useTile(e);
  const x = e.x ?? {};
  const on = lit(e) && !isDead(e);
  const light = e.domain === "light";
  const cover = e.domain === "cover";
  const value = cover ? Math.round(x.pos ?? 0) : !on ? 0 : light ? (e.bri ?? 100) : Math.round(x.pct ?? 100);
  const Icon = light ? Sun : cover ? Blinds : Fan;
  return (
    <div ref={el} className={cn("hm-tile", on && "on", !e.online && "hm-dead")}>
      <button type="button" className="hm-hit" {...(switches ? { role: "switch", "aria-checked": on } : {})} aria-label={`${e.name}, ${stateWords(e)}`} {...press} />
      <div className="hm-row pointer-events-none"><Round e={e} /><div className="hm-tx hm-grow"><b className="hm-cut">{e.name}</b><span>{stateWords(e)}</span></div></div>
      <Slider
        label={light ? `Brightness, ${e.name}` : cover ? `How far open, ${e.name}` : `Speed, ${e.name}`}
        value={value}
        number={false}
        colour={light ? `color-mix(in srgb, ${colourOf(e)} 72%, transparent)` : undefined}
        icon={<Icon className="h-[18px] w-[18px]" aria-hidden />}
        disabled={!e.online}
        onSet={(v) => (light ? act.dim(e, v) : void act.send(e, cover ? "position" : "speed", v))}
      />
    </div>
  );
}
