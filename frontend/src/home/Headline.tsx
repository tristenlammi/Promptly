import { useQueryClient } from "@tanstack/react-query";
import { Lightbulb, Loader2, Lock, LockOpen, Music, PowerOff, RefreshCw, Settings, Thermometer } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { Home } from "@/api/home";
import { toast } from "@/store/toastStore";
import { cn } from "@/utils/cn";

import { reachable, useDo } from "./act";
import type { SettingsView } from "./HomeSettingsSheet";
import { keyOf } from "./kinds";
import { look } from "./live";
import { insideTemp } from "./shows";
import { countedLights, doorsOf, headline, issuesOf, lightsOn, lockedUp, playing, quietOnes, reachOf, SILENT } from "./state";
import { clockWords } from "./words";

/** How the home is, in a line: what needs a look first, with what puts it right; and the facts, each a tap from more. */
export function Headline({ home, onSettings }: { home: Home; onSettings: (v: SettingsView) => void }) {
  const { send, open, sheet: onSheet } = useDo();
  const reach = reachOf(home);
  const issues = issuesOf(home);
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

  if (reach === "away") return <Away home={home} onSettings={onSettings} />;
  if (reach === "starting") {
    return (
      <section className="hm-how" aria-label="How your home is">
        <div className="hm-say" role="status">
          <div><h2>Connecting to your home</h2>
          <p className="hm-sub">{home.entities.length > 0 ? "What you see below is from last time. It catches up by itself." : "Your rooms show here in a moment."}</p></div>
        </div>
      </section>
    );
  }
  if (home.entities.length === 0) return null;
  const first = issues[0];
  const lone = issues.length > 0 && (first.loud || issues.length === 1);
  const on = lightsOn(home).length;
  const lights = countedLights(home).length > 0;
  const doors = doorsOf(home);
  const shut = lockedUp(doors);
  // (One nobody wants warnings about can stand open without the page being upset about it.)
  const warn = shut?.open && issues.some((i) => i.loud && i.entity && doors.includes(i.entity));
  const temp = insideTemp(home);
  const music = playing(home).length;
  // Switched off at the wall, most often: worth knowing, not worth a headline.
  const quiet = quietOnes(home).length;
  return (
    <section className="hm-how" aria-label="How your home is">
      <div className="hm-say" role="group" aria-label={first ? "Worth a look" : undefined}>
        <div>
          <h2 aria-live="polite">{first ? headline(issues) : back ? "Back, and all is well" : "All is well"}</h2>
          {first && <p className="hm-sub">{lone ? first.say : issues.slice(0, 2).map((i) => i.title).join(". ") + "."}</p>}
        </div>
        {first && (!lone || issues.length > 1 || first.fix || first.entity) && (
          <div className="hm-acts">
            {lone && first.fix && first.entity && <button type="button" className="hm-btn go" onClick={() => reachable(first.entity) && void send(first.entity!, first.fix!.action)}>{first.fix.words}</button>}
            {lone && !first.fix && first.entity && <button type="button" className="hm-btn" onClick={() => open(keyOf(first.entity!))}>Show it</button>}
            {lone ? issues.length > 1 && <button type="button" className="hm-btn" onClick={() => onSheet("issues")}>{issues.length - 1} more</button> : <button type="button" className="hm-btn" onClick={() => onSheet("issues")}>See {issues.length === 2 ? "both" : "them all"}</button>}
          </div>
        )}
      </div>
      <div className="hm-facts" role="group" aria-label="At a glance">
        {lights && <button type="button" className="hm-chip" aria-label={on ? `${on} light${on === 1 ? "" : "s"} on` : "All lights off"} onClick={() => onSheet("lights")}><Lightbulb width={18} height={18} aria-hidden />{on ? `${on} on` : "All off"}</button>}
        {shut && <button type="button" className={cn("hm-chip", warn && "warn")} onClick={() => onSheet("doors")}>{shut.open ? <LockOpen width={18} height={18} aria-hidden /> : <Lock width={18} height={18} aria-hidden />}{shut.words}</button>}
        {temp && (temp.e ? <button type="button" className="hm-chip" aria-label={temp.silent ? `Temperature: ${SILENT}` : `${temp.says} inside`} onClick={() => open(keyOf(temp.e!))}><Thermometer width={18} height={18} aria-hidden />{temp.silent ? SILENT : temp.says}</button> : <span className="hm-chip"><Thermometer width={18} height={18} aria-hidden />{SILENT}</span>)}
        {music > 0 && <button type="button" className="hm-chip" onClick={() => onSheet("playing")}><Music width={18} height={18} aria-hidden />{music} playing</button>}
        {quiet > 0 && <button type="button" className="hm-chip" onClick={() => onSheet("issues")}><PowerOff width={17} height={17} aria-hidden />{quiet} not answering</button>}
      </div>
    </section>
  );
}

function Away({ home, onSettings }: { home: Home; onSettings: (v: SettingsView) => void }) {
  const qc = useQueryClient();
  const [trying, setTrying] = useState(false);
  const seen = home.boxes.map((b) => b.last_seen_at).filter((s): s is string => !!s).sort().pop();
  const waits = home.boxes[0]?.waits === true;
  const again = async () => {
    setTrying(true);
    const [ok] = await Promise.all([look(qc, home.id), new Promise((r) => window.setTimeout(r, 700))]);
    setTrying(false);
    if (!ok) toast.error("Promptly itself can't be reached right now.");
  };
  return (
    <section className="hm-how" aria-label="How your home is">
      <div className="hm-say">
        <div role="status">
          <h2>Can't reach your home</h2>
          <p className="hm-sub">{home.boxes[0]?.trouble}</p>
          <p className="hm-sub">{home.entities.length > 0 && seen ? `This is how things were at ${clockWords(seen)}. ` : ""}{waits ? "" : "Promptly keeps trying, and this page comes back by itself."}</p>
        </div>
        <div className="hm-acts">
          {!waits && <button type="button" className="hm-btn" disabled={trying} onClick={() => void again()}>{trying ? <Loader2 className="h-[18px] w-[18px] animate-spin" aria-hidden /> : <RefreshCw className="h-[18px] w-[18px]" aria-hidden />}{trying ? "Trying" : "Try again"}</button>}
          {home.can_manage && <button type="button" className="hm-btn" onClick={() => onSettings("connection")}><Settings className="h-[18px] w-[18px]" aria-hidden />The connection</button>}
        </div>
      </div>
    </section>
  );
}
