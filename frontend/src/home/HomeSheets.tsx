import { CircleAlert, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { Home, HomeEntity } from "@/api/home";
import { Dialog } from "@/components/shared/Dialog";

import { reachable, useDo } from "./act";
import { AutomationsPanel } from "./automations/AutomationsPanel";
import { BatteryLine, SceneButton } from "./board/cards";
import { batteriesIn, scenesIn, type WidgetType } from "./board/layout";
import { DeviceRows } from "./DeviceRow";
import { Round } from "./icons";
import { byKind, isScene, isTile, keyOf } from "./kinds";
import { countedLights, doorsOf, headline, issuesOf, lightsOn, lockedUp, playing, quietOnes } from "./state";
import { ShowOnToday } from "./today/ShowOnToday";
import { isReading } from "./words";

/** The short sheets behind the page's headline, its facts and its search. */

export type SheetName = "find" | "lights" | "doors" | "playing" | "issues" | "scenes" | "batteries" | "automations";
/** The card each of them belongs to, which can be on Today. */
const CARD: Partial<Record<SheetName, WidgetType>> = { lights: "lights", doors: "doors", playing: "music", scenes: "scenes", batteries: "batteries", automations: "automations" };

export function HomeSheets({ home, open, onClose }: { home: Home; open: SheetName | null; onClose: () => void }) {
  // Which one it was stays while it closes.
  const last = useRef<SheetName>("find");
  if (open) last.current = open;
  const which = last.current;
  // The lights that were on when it opened stay in the list, so one turned off by mistake is right there.
  const [kept, setKept] = useState<string[]>([]);
  useEffect(() => {
    if (open === "lights") setKept(lightsOn(home).map(keyOf));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const on = lightsOn(home).length;
  const [one, setOne] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => setOne(null), [open]);
  const issues = open === "issues" ? issuesOf(home) : [];
  const doors = doorsOf(home);
  const views: Record<SheetName, [string, () => ReactNode]> = {
    find: ["Find a device", () => <Find home={home} />],
    lights: [on ? `${on} light${on === 1 ? "" : "s"} on` : "Every light is off", () => <Lights home={home} kept={kept} />],
    doors: [lockedUp(doors)?.open ? "Not locked up" : "Locked up", () => <DeviceRows home={home} list={doors} label="Locks and doors" />],
    playing: [playing(home).length ? "Playing now" : "Nothing playing", () => <DeviceRows home={home} list={home.entities.filter((e) => e.domain === "media_player" && !e.grp).sort((a, b) => Number(b.state === "playing") - Number(a.state === "playing") || a.name.localeCompare(b.name))} label="Speakers and TVs" />],
    issues: [issues.length ? "Worth a look" : quietOnes(home).length ? "Not answering" : headline([]), () => <Issues home={home} />],
    scenes: ["Scenes", () => <Scenes home={home} />],
    batteries: ["Batteries", () => <div className="hm-list px-3 py-1.5">{batteriesIn(home).map((b) => <BatteryLine key={keyOf(b.e)} {...b} />)}</div>],
    automations: [one?.name ?? "Automations", () => <AutomationsPanel home={home} one={one?.id ?? null} onOne={setOne} />],
  };
  const [title, body] = views[which];
  return (
    <Dialog open={open !== null} onClose={onClose} title={title} size={which === "find" || which === "automations" ? "md" : "sm"}>
      <div className="hm hm-stack pb-2">
        {open && body()}
        {open && CARD[open] && !one && <ShowOnToday w={{ type: CARD[open]!, size: "s" }} />}
      </div>
    </Dialog>
  );
}

const MOST = 60;
function Find({ home }: { home: Home }) {
  const [q, setQ] = useState("");
  const rooms = useMemo(() => new Map(home.areas.map((a) => [a.id, a.name])), [home.areas]);
  const all = useMemo(() => home.entities.filter((e) => isTile(e, home.entities) || isReading(e)).sort((a, b) => Number(isReading(a)) - Number(isReading(b)) || byKind(a, b)), [home.entities]);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const match = (e: HomeEntity) => {
    const said = `${e.name} ${(e.area && rooms.get(e.area)) || ""}`.toLowerCase();
    return words.every((w) => said.includes(w));
  };
  const list = all.filter(match);
  const scenes = words.length ? home.entities.filter((e) => isScene(e) && match(e)) : [];
  return (
    <>
      <label className="hm-find">
        <Search className="h-[18px] w-[18px]" aria-hidden /><span className="sr-only">Find a device</span>
        <input data-autofocus className="hm-field" placeholder="Lamp, kitchen, door" value={q} autoComplete="off" onChange={(e) => setQ(e.target.value)} />
      </label>
      {scenes.length > 0 && <div className="flex flex-wrap gap-2" role="group" aria-label="Scenes">{scenes.map((e) => <SceneButton key={keyOf(e)} e={e} className="!flex-none" />)}</div>}
      {list.length > 0 ? <DeviceRows home={home} list={list.slice(0, MOST)} label="Devices" /> : scenes.length === 0 && <p className="hm-muted">Nothing called “{q.trim()}” in this home.</p>}
      {list.length > MOST && <p className="hm-muted text-[13px]">{list.length - MOST} more. Type a name or a room to find them.</p>}
    </>
  );
}

function Lights({ home, kept }: { home: Home; kept: string[] }) {
  const { allOff } = useDo();
  const list = countedLights(home).filter((e) => (kept.includes(keyOf(e)) || (e.state === "on" && e.online))).sort(byKind);
  const online = home.entities.some((e) => e.online);
  return (
    <>
      {lightsOn(home).length > 0 && <button type="button" className="hm-btn wide" onClick={() => reachable({ online }) && allOff()}>Turn them all off</button>}
      {list.length > 0 ? <DeviceRows home={home} list={list} label="Lights" /> : <p className="hm-muted">Lights you turn on will be listed here.</p>}
    </>
  );
}

function Issues({ home }: { home: Home }) {
  const { send, open } = useDo();
  const list = issuesOf(home);
  const quiet = quietOnes(home);
  const silent = quiet.length > 0 && (
    <section aria-label="Not answering">
      {list.length > 0 && <h3>Not answering</h3>}
      <DeviceRows home={home} list={quiet} label="Not answering" />
      <p className="hm-muted mt-2.5 text-[13px]">Most often it's switched off at the wall. It comes back here by itself.</p>
    </section>
  );
  if (list.length === 0) return silent || <p className="hm-muted">Nothing needs a look.</p>;
  return (
    <>
    <ul className="hm-list" aria-label="Worth a look">
      {list.map((i) => (
        <li key={i.key}>
          <div className="hm-li !items-start !py-3.5">
            {i.entity ? <Round e={i.entity} /> : <span className="hm-ic warn"><CircleAlert width={18} height={18} aria-hidden /></span>}
            <div className="hm-grow">
              <span className="nm">{i.title}</span>
              <span className="st">{i.say}</span>
              {i.entity && (
                <div className="mt-2.5">
                  {i.fix ? <button type="button" className="hm-btn" onClick={() => reachable(i.entity) && void send(i.entity!, i.fix!.action)}>{i.fix.words}</button> : <button type="button" className="hm-btn" onClick={() => open(keyOf(i.entity!))}>Show it</button>}
                </div>
              )}
            </div>
          </div>
        </li>
      ))}
    </ul>
    {silent}
    </>
  );
}

function Scenes({ home }: { home: Home }) {
  const list = scenesIn(home);
  const groups = [{ id: "", name: "Whole home" }, ...home.areas].map((a) => ({ ...a, list: list.filter((e) => (e.area && home.areas.some((x) => x.id === e.area) ? e.area : "") === a.id) })).filter((g) => g.list.length > 0);
  if (groups.length === 0) return <p className="hm-muted">No scenes yet.</p>;
  return (
    <>
      {groups.map((g) => (
        <section key={g.id || "home"} aria-label={g.name}>
          {groups.length > 1 && <h3>{g.name}</h3>}
          <div className="flex flex-wrap gap-2">{g.list.map((e) => <SceneButton key={keyOf(e)} e={e} />)}</div>
        </section>
      ))}
    </>
  );
}
