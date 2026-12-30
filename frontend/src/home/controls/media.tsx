import { useQuery } from "@tanstack/react-query";
import { Music, Pause, Play, SkipBack, SkipForward, Square, Volume2, VolumeX } from "lucide-react";
import { useEffect, useState } from "react";

import { homeApi, type Home, type HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

import { Round } from "../icons";
import { can, groupable, isDead } from "../kinds";
import { Slider } from "../Slider";
import { PowerRow, Row, Toggle, type Go } from "./parts";

/** Speakers and TVs. */

/** The picture of what's playing, fetched through Home Assistant. A note stands in if there is none. */
export function Art({ homeId, e, size, round = 14 }: { homeId: string; e: HomeEntity; size: number; round?: number }) {
  const mark = e.x?.art;
  const { data } = useQuery({
    queryKey: ["home", "art", homeId, e.box_id, e.id, mark],
    queryFn: () => homeApi.art(homeId, e.box_id, e.id),
    enabled: !!mark && e.online,
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
  });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!data) return setUrl(null);
    const made = URL.createObjectURL(data);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [data]);
  return (
    <span className="hm-art" style={{ width: size, height: size, borderRadius: round }}>
      {url ? <img src={url} alt="" draggable={false} /> : <Music style={{ width: size * 0.32, height: size * 0.32 }} aria-hidden />}
    </span>
  );
}

/** Play or pause, whichever it can do now; ``null`` when neither. */
export function playButton(e: HomeEntity): { action: "play" | "pause" | "stop"; words: string } | null {
  const going = e.state === "playing" || e.state === "buffering";
  if (going && can(e, "pause")) return { action: "pause", words: "Pause" };
  if (going && Array.isArray(e.x?.can) && can(e, "stop")) return { action: "stop", words: "Stop" };
  return can(e, "play") && !going ? { action: "play", words: "Play" } : null;
}
export const PlayIcon = ({ e, className }: { e: HomeEntity; className: string }) => {
  const b = playButton(e);
  const Icon = b?.action === "pause" ? Pause : b?.action === "stop" ? Square : Play;
  return <Icon className={className} aria-hidden />;
};

export function MediaControls({ home, e, dead, go }: { home: Home; e: HomeEntity; dead: boolean; go: Go }) {
  const x = e.x ?? {};
  const tv = e.cls === "tv" || e.cls === "receiver";
  const off = ["off", "standby"].includes(e.state);
  // (Something that doesn't say what a device can do: then only what it always had is drawn.)
  const told = Array.isArray(x.can);
  const button = playButton(e);
  const others = groupable(home.entities, e);
  const members = (x.members ?? []).filter((m) => m !== e.id);
  const showing = !off && !!(x.title || x.art);
  const roomOf = (o: HomeEntity) => home.areas.find((a) => a.id === o.area)?.name;
  return (
    <>
      {told && (can(e, "on") || can(e, "off")) && <PowerRow e={e} on={!off} dead={dead} go={go} />}
      {(showing || !tv) && !(tv && off) && (
        <div className="grid justify-items-center gap-4 text-center">
          <Art homeId={home.id} e={e} size={212} round={26} />
          <div className="max-w-full">
            <b className="block text-[19px] font-semibold tracking-tight">{showing ? (x.title ?? "Playing") : "Nothing playing"}</b>
            {showing && x.artist && <p className="hm-muted text-[15px]">{x.artist}</p>}
            {showing && x.src && <p className="hm-muted mt-0.5 text-[13px]">From {x.src}</p>}
          </div>
        </div>
      )}
      {(button || (told && (can(e, "prev") || can(e, "next")))) && !(tv && off) && (
        <div className="flex items-center justify-center gap-[18px]" role="group" aria-label="Playback">
          {told && can(e, "prev") && <button type="button" className="hm-rb" aria-label="Previous" disabled={dead} onClick={() => go("prev")}><SkipBack className="h-[18px] w-[18px]" aria-hidden /></button>}
          {button && <button type="button" className="hm-rb big" aria-label={button.words} disabled={dead} onClick={() => go(button.action)}><PlayIcon e={e} className="h-6 w-6" /></button>}
          {told && can(e, "next") && <button type="button" className="hm-rb" aria-label="Next" disabled={dead} onClick={() => go("next")}><SkipForward className="h-[18px] w-[18px]" aria-hidden /></button>}
        </div>
      )}
      {typeof x.vol === "number" && can(e, "vol") && !(tv && off) && (
        <div className="flex items-center gap-2">
          <div className="hm-grow"><Slider label="Volume" text="" value={x.vol} icon={<Volume2 className="h-[18px] w-[18px]" aria-hidden />} disabled={dead} onSet={(v) => go("volume", v)} /></div>
          {told && can(e, "mute") && typeof x.muted === "boolean" && (
            <button type="button" className={cn("hm-rb", x.muted && "!bg-[var(--hm-solid)] !text-[var(--hm-solid-ink)]")} aria-label={x.muted ? "Unmute" : "Mute"} aria-pressed={x.muted} disabled={dead} onClick={() => go("mute", !x.muted)}><VolumeX className="h-[18px] w-[18px]" aria-hidden /></button>
          )}
        </div>
      )}
      {told && can(e, "src") && (x.srcs?.length ?? 0) > 0 && (
        <label className="block">
          <h3>{tv ? "Input" : "Playing from"}</h3>
          <select className="hm-field" value={x.src && x.srcs!.includes(x.src) ? x.src : ""} disabled={dead} onChange={(ev) => ev.target.value && go("source", ev.target.value)}>
            {!(x.src && x.srcs!.includes(x.src)) && <option value="">Choose…</option>}
            {x.srcs!.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
      )}
      {others.length > 0 && (
        <div>
          <h3>Also playing on</h3>
          <ul className="hm-list" aria-label="Play together with">
            {others.map((o) => {
              const inGroup = members.includes(o.id);
              return (
                <li key={o.id}>
                  <Row lead={<Round e={o} />} name={o.name} note={inGroup ? "In step with this one" : isDead(o) || o.asleep ? "Off" : o.state === "playing" ? "Playing something else" : roomOf(o)}>
                    <Toggle on={inGroup} label={`Play together with ${o.name}`} disabled={dead || isDead(o) || o.asleep} onFlip={() => (inGroup ? go("unjoin", undefined, o) : go("join", [o.id]))} />
                  </Row>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}
