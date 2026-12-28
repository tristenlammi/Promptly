import { useQueryClient } from "@tanstack/react-query";
import { Lightbulb, Loader2, Lock, LockOpen, Music, RefreshCw, Thermometer } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { Home } from "@/api/home";
import { toast } from "@/store/toastStore";
import { cn } from "@/utils/cn";

import { reachable, useDo } from "./act";
import type { SheetName } from "./HomeSheets";
import { keyOf } from "./kinds";
import { look } from "./live";
import { doorsOf, headline, issuesOf, lightsOn, mainAir, playing, reachOf } from "./state";
import { degrees } from "./Target";
import { clockWords } from "./words";

/** How the home is, in a sentence: what needs a look first, with what puts it right; and the facts, each a tap from more. */
export function Headline({ home, onSheet }: { home: Home; onSheet: (s: SheetName) => void }) {
  const { send, open } = useDo();
  const reach = reachOf(home);
  const issues = issuesOf(home);
  // "Starting" becomes "can't reach" by the clock alone: nothing else changes to say so.
  const [, tick] = useState(0);
  useEffect(() => {
    if (reach !== "starting") return;
    const t = window.setInterval(() => tick((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, [reach]);
  // Just back after being away: said for a moment.
  const was = useRef(reach);
  const [back, setBack] = useState(false);
  useEffect(() => {
    if (was.current === "away" && reach === "well") {
      setBack(true);
      const t = window.setTimeout(() => setBack(false), 5000);
      was.current = reach;
      return () => window.clearTimeout(t);
    }
    was.current = reach;
  }, [reach]);

  if (reach === "away") return <Away home={home} onSheet={onSheet} />;
  if (reach === "starting") {
    return (
      <section className="hm-how" aria-label="How your home is">
        <div className="hm-grow" role="status">
          <h2>Home is starting up</h2>
          <p className="hm-sub">This takes a minute or two, a little longer the very first time. This page fills in by itself.{home.entities.length > 0 ? " What you see below is from last time." : ""}</p>
        </div>
      </section>
    );
  }
  if (home.entities.length === 0) return null;
  const first = issues[0];
  const lone = issues.length > 0 && (first.loud || issues.length === 1);
  const on = lightsOn(home).length;
  const lights = home.entities.some((e) => e.domain === "light");
  const doors = doorsOf(home);
  const unlocked = issues.find((i) => i.loud && i.entity && doors.includes(i.entity));
  const air = mainAir(home);
  const music = playing(home).length;
  return (
    <section className="hm-how" aria-label="How your home is">
      <div className="hm-grow">
        <h2 aria-live="polite">{first ? headline(issues) : back ? "Back, and all is well" : "All is well"}</h2>
        {first && (
          <>
            <p className="hm-sub">{lone ? first.say : issues.slice(0, 2).map((i) => i.title).join(". ") + "."}</p>
            {(!lone || issues.length > 1 || first.fix || first.entity) && (
              <div className="hm-acts">
                {lone && first.fix && first.entity && <button type="button" className="hm-btn go" onClick={() => reachable(first.entity) && void send(first.entity!, first.fix!.action)}>{first.fix.words}</button>}
                {lone && !first.fix && first.entity && <button type="button" className="hm-btn" onClick={() => open(keyOf(first.entity!))}>Show it</button>}
                {lone ? issues.length > 1 && <button type="button" className="hm-btn" onClick={() => onSheet("issues")}>{issues.length - 1} more to look at</button> : <button type="button" className="hm-btn" onClick={() => onSheet("issues")}>See {issues.length === 2 ? "both" : "them all"}</button>}
              </div>
            )}
          </>
        )}
      </div>
      <div className="hm-facts" role="group" aria-label="At a glance">
        {lights && <button type="button" className="hm-chip" aria-label={on ? `${on} light${on === 1 ? "" : "s"} on` : "All lights off"} onClick={() => onSheet("lights")}><Lightbulb width={18} height={18} aria-hidden />{on ? `${on} on` : "All off"}</button>}
        {doors.length > 0 && <button type="button" className={cn("hm-chip", unlocked && "warn")} onClick={() => onSheet("doors")}>{unlocked ? <LockOpen width={18} height={18} aria-hidden /> : <Lock width={18} height={18} aria-hidden />}{unlocked ? (unlocked.entity!.domain === "lock" ? "Not locked" : "Open") : "Locked"}</button>}
        {air && <button type="button" className="hm-chip" aria-label={`${degrees(air.x!.cur!)} degrees inside`} onClick={() => open(keyOf(air))}><Thermometer width={18} height={18} aria-hidden />{degrees(air.x!.cur!)}°</button>}
        {music > 0 && <button type="button" className="hm-chip" onClick={() => onSheet("playing")}><Music width={18} height={18} aria-hidden />{music} playing</button>}
      </div>
    </section>
  );
}

function Away({ home, onSheet }: { home: Home; onSheet: (s: SheetName) => void }) {
  const qc = useQueryClient();
  const [trying, setTrying] = useState(false);
  const seen = home.boxes.map((b) => b.last_seen_at).filter((s): s is string => !!s).sort().pop();
  const again = async () => {
    setTrying(true);
    const [ok] = await Promise.all([look(qc, home.id), new Promise((r) => window.setTimeout(r, 700))]);
    setTrying(false);
    if (!ok) toast.error("Promptly itself can't be reached right now.");
  };
  return (
    <section className="hm-how" aria-label="How your home is">
      <div className="hm-grow">
        <div role="status">
          <h2>Can't reach your home</h2>
          <p className="hm-sub">{home.entities.length > 0 && seen ? `This is how things were at ${clockWords(seen)}. Nothing can be switched until it's back.` : "Its box hasn't connected. Your devices show here when it does."}</p>
        </div>
        <div className="hm-acts">
          <button type="button" className="hm-btn" disabled={trying} onClick={() => void again()}>{trying ? <Loader2 className="h-[18px] w-[18px] animate-spin" aria-hidden /> : <RefreshCw className="h-[18px] w-[18px]" aria-hidden />}{trying ? "Trying" : "Try again"}</button>
          <button type="button" className="hm-btn" onClick={() => onSheet("check")}>What to check</button>
        </div>
      </div>
    </section>
  );
}
