import { Check, ChevronRight, LayoutGrid, Plus, Rows3, Search, Sparkles, Star, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import type { Home, HomeEntity } from "@/api/home";
import { Sheet } from "@/components/shared/Sheet";
import { toast } from "@/store/toastStore";
import { cn } from "@/utils/cn";

import { Round } from "../icons";
import { byKind, isZone, keyOf } from "../kinds";
import { isReading } from "../words";
import { isFull, itemsOf, MAX_ITEMS, nameOf, NO_ROOM, pickable, roomsOf, scenesIn, sizesIn, speakersOf, startingLayout, type Widget } from "./layout";
import { says, Where } from "./Tile";

/**
 * "Add": the widgets themselves, as they'd look with the home as it is now,
 * a tap each. A group or a row of scenes is picked from a list instead; that
 * list also opens on one that's already on the page, to change it.
 */

type Draft = Omit<Widget, "id">;
type Step = "gallery" | "scenes" | "group";
const TABS = ["Suggested", "Rooms", "Lights", "Air", "Sound", "Doors", "More"] as const;
type Tab = (typeof TABS)[number];

export function AddWidgetSheet({
  open,
  home,
  widgets,
  editing,
  draw,
  onClose,
  onAdd,
  onTakeOff,
  onChange,
}: {
  open: boolean;
  home: Home;
  widgets: Widget[];
  /** A group or scenes widget to change, instead of adding one. */
  editing: Widget | null;
  /** What a widget would look like. */
  draw: (w: Widget) => ReactNode;
  onClose: () => void;
  onAdd: (w: Draft) => void;
  onTakeOff: (id: string) => void;
  onChange: (id: string, to: Partial<Widget>) => void;
}) {
  const [step, setStep] = useState<Step>("gallery");
  const [tab, setTab] = useState<Tab>("Suggested");
  const [name, setName] = useState("");
  const [ticked, setTicked] = useState<string[]>([]);
  useEffect(() => {
    if (!open) return;
    setStep(editing ? (editing.type === "scenes" ? "scenes" : "group") : "gallery");
    setName(editing?.title ?? "");
    setTicked(editing?.items ?? []);
    setTab("Suggested");
  }, [open, editing]);

  const start = (to: Step, called = "") => {
    setStep(to);
    setName(called);
    setTicked([]);
  };
  const finish = () => {
    const type = step === "scenes" ? "scenes" : "group";
    const title = name.trim().slice(0, 60) || (type === "scenes" ? "Scenes" : "Group");
    if (editing) onChange(editing.id, { title, items: ticked });
    else {
      onAdd({ type, size: type === "scenes" && ticked.length === 1 ? "s" : "l", title, items: ticked });
      toast.success(`${title} added`);
    }
    onClose();
  };
  const picking = step !== "gallery";
  const title = step === "gallery" ? "Add to your page" : step === "scenes" ? (editing ? "Change these scenes" : "Which scenes?") : editing ? "Change this group" : "Which devices?";
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      size={picking ? "sm" : "lg"}
      footer={
        picking ? (
          <div className="hm flex w-full gap-2">
            <button type="button" className="hm-btn hm-grow" onClick={editing ? onClose : () => setStep("gallery")}>{editing ? "Cancel" : "Back"}</button>
            <button type="button" className="hm-btn go hm-grow" disabled={ticked.length === 0} onClick={finish}>{editing ? "Save" : ticked.length > 1 ? `Add ${ticked.length}` : "Add"}</button>
          </div>
        ) : undefined
      }
    >
      <div className="hm hm-stack pb-2">
        {!picking && open && <Gallery home={home} widgets={widgets} tab={tab} onTab={setTab} draw={draw} onAdd={onAdd} onTakeOff={onTakeOff} onPick={start} />}
        {picking && <Picker key={step} home={home} what={step} name={name} onName={setName} ticked={ticked} onTicked={setTicked} />}
      </div>
    </Sheet>
  );
}

// ------------------------------------------------------------------ the widgets themselves

/** The widget on the page that shows the same thing, if there is one. */
const already = (widgets: Widget[], d: Draft) =>
  widgets.find((w) => w.type === d.type && (d.type === "device" ? w.key === d.key : d.type === "room" ? (w.area ?? "") === (d.area ?? "") : d.type === "scenes" ? (w.items ?? []).join() === (d.items ?? []).join() : true));

function offers(home: Home, tab: Tab): Draft[] {
  const all = pickable(home);
  const biggest = (d: Draft): Draft => {
    const can = sizesIn(home, { ...d, id: "" });
    return { ...d, size: can.includes("m") ? "m" : can[0] };
  };
  const dev = (e: HomeEntity): Draft => ({ type: "device", size: "s", key: keyOf(e), title: e.name });
  const kind = (...domains: string[]) => all.filter((e) => domains.includes(e.domain)).sort(byKind);
  const rooms = roomsOf(home).filter((r) => r.id);
  switch (tab) {
    case "Suggested": {
      const own = startingLayout(home).filter((w) => !["rest", "scenes", "automations"].includes(w.type)).map(({ id: _id, ...d }) => d);
      const busy = rooms.slice().sort((a, b) => b.list.length - a.list.length).slice(0, 2);
      const more: Draft[] = [{ type: "lights", size: "m" }, ...busy.map((r): Draft => ({ type: "room", size: "m", area: r.id, title: r.name })), ...kind("light").slice(0, 4).map(dev)];
      return [...own, ...more.filter((d) => !already(own as Widget[], d))].filter((d) => d.type !== "lights" || kind("light").length > 0);
    }
    case "Rooms":
      return rooms.map((r) => ({ type: "room", size: "s", area: r.id, title: r.name }));
    case "Lights":
      return [...(kind("light").length > 1 ? [{ type: "lights", size: "m" } as Draft] : []), ...kind("light").map(dev)];
    case "Air":
      return [...kind("climate").filter((e) => !isZone(e)).map((e) => biggest(dev(e))), ...kind("climate").filter(isZone).map(dev), ...kind("fan", "humidifier").map(dev)];
    case "Sound":
      return [...(speakersOf(home).length > 0 ? [{ type: "music", size: "m" } as Draft] : []), ...kind("media_player").map((e) => biggest(dev(e)))];
    case "Doors":
      return kind("lock", "cover").map(dev);
    default: {
      const known = ["light", "climate", "fan", "humidifier", "media_player", "lock", "cover"];
      return all.filter((e) => !known.includes(e.domain)).sort((a, b) => Number(isReading(a)) - Number(isReading(b)) || byKind(a, b)).map(dev);
    }
  }
}

function Gallery({ home, widgets, tab, onTab, draw, onAdd, onTakeOff, onPick }: { home: Home; widgets: Widget[]; tab: Tab; onTab: (t: Tab) => void; draw: (w: Widget) => ReactNode; onAdd: (d: Draft) => void; onTakeOff: (id: string) => void; onPick: (to: Step, called?: string) => void }) {
  const sets = useMemo(() => TABS.map((t) => [t, offers(home, t)] as const).filter(([t, l]) => t === "More" || l.length > 0), [home]);
  const list = sets.find(([t]) => t === tab)?.[1] ?? [];
  const any = pickable(home).length > 0;
  const where = useMemo(() => { const names = new Map(home.areas.map((a) => [a.id, a.name])); return (e: HomeEntity) => (e.area ? names.get(e.area) : undefined); }, [home.areas]);
  const whole = (["scenes", "automations", "rest"] as const).filter((t) => !widgets.some((w) => w.type === t && !w.items?.length) && (t !== "scenes" || scenesIn(home).length > 0));
  const whats: Record<(typeof whole)[number], [LucideIcon, string, string]> = {
    scenes: [Sparkles, "All scenes", "Every scene your home has, in a row"],
    automations: [Rows3, "Automations", "What to say for each, and running it with a tap"],
    rest: [LayoutGrid, "Rooms", "Every room without a widget of its own, new ones too"],
  };
  return (
    <>
      <div className="hm-tabs !mt-0" role="tablist" aria-label="Kinds of widgets">
        {sets.map(([t]) => <button key={t} type="button" role="tab" aria-selected={t === tab} className="hm-chip" onClick={() => onTab(t)}>{t}</button>)}
      </div>
      {tab === "More" && (
        <div className="hm-list">
          <Pick icon={Star} title="Favourites" says="The devices you use most, with one switch for them all" disabled={!any} onPick={() => onPick("group", "Favourites")} />
          <Pick icon={Rows3} title="A group of devices" says="Any you choose, under a name of your own" disabled={!any} onPick={() => onPick("group")} />
          {scenesIn(home).length > 0 && <Pick icon={Sparkles} title="Some scenes" says="One as a button, or a few in a row" onPick={() => onPick("scenes")} />}
          {whole.map((t) => <Pick key={t} icon={whats[t][0]} title={whats[t][1]} says={whats[t][2]} onPick={() => { onAdd({ type: t, size: "l" }); toast.success(`${whats[t][1]} added`); }} plus />)}
        </div>
      )}
      {list.length > 0 && (
        <div className="hm-pick">
          <Where.Provider value={where}><div className="hm-tiles">
            {list.map((d) => {
              const w: Widget = { ...d, id: "offer" };
              const body = draw(w);
              if (body === null) return null;
              const has = already(widgets, d);
              const called = nameOf(home, w);
              return (
                <div key={`${d.type}/${d.key ?? d.area ?? ""}`} className={cn("hm-w", isFull(home, w) ? "full" : d.size, d.type === "room" && "room", has && "has")}>
                  <div className="in" {...{ inert: "" }}>{body}</div>
                  <span className="plus" aria-hidden>{has ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}</span>
                  <button
                    type="button"
                    aria-label={has ? `${called} is on your page. Take it off` : `Add ${called}`}
                    aria-pressed={!!has}
                    onClick={() => {
                      if (has) onTakeOff(has.id);
                      else {
                        onAdd(d);
                        toast.success(widgets.some((x) => x.type === "rest") ? `${called} added, above Rooms` : `${called} added`);
                      }
                    }}
                  />
                </div>
              );
            })}
          </div></Where.Provider>
        </div>
      )}
    </>
  );
}

function Pick({ icon: Icon, title, says: line, onPick, disabled, plus }: { icon: LucideIcon; title: string; says: string; onPick: () => void; disabled?: boolean; plus?: boolean }) {
  return (
    <button type="button" className="hm-li" disabled={disabled} onClick={onPick}>
      <span className="hm-ic"><Icon width={18} height={18} aria-hidden /></span>
      <span className="hm-grow"><span className="nm">{title}</span><span className="st">{line}</span></span>
      {plus ? <Plus className="h-[18px] w-[18px] shrink-0" aria-hidden /> : <ChevronRight className="h-[18px] w-[18px] shrink-0 text-[var(--text-muted)]" aria-hidden />}
    </button>
  );
}

// ------------------------------------------------------------------ picking several

function Picker({ home, what, name, onName, ticked, onTicked }: { home: Home; what: "scenes" | "group"; name: string; onName: (n: string) => void; ticked: string[]; onTicked: (t: string[]) => void }) {
  const [q, setQ] = useState("");
  const roomName = useMemo(() => {
    const by = new Map(home.areas.map((a) => [a.id, a.name]));
    return (e: HomeEntity) => (e.area && by.get(e.area)) || "";
  }, [home.areas]);
  // The ones already in it first, as they were when it opened: ticking one doesn't move it.
  const [first] = useState(() => new Set(itemsOf(home, { id: "", type: "group", size: "l", items: ticked }).map(keyOf)));
  const list = useMemo(() => (what === "scenes" ? scenesIn(home) : pickable(home)).slice().sort((a, b) => Number(first.has(keyOf(b))) - Number(first.has(keyOf(a))) || roomName(a).localeCompare(roomName(b)) || a.name.localeCompare(b.name)), [home, what, first, roomName]);
  const want = q.trim().toLowerCase();
  const tick = (key: string) => onTicked(ticked.includes(key) ? ticked.filter((k) => k !== key) : ticked.length >= MAX_ITEMS ? ticked : [...ticked, key]);
  return (
    <>
      <label className="block text-[13px] font-medium"><span className="mb-1.5 block">{what === "scenes" ? "Name, shown when there's more than one" : "Name"}</span>
        <input className="hm-field" value={name} maxLength={60} placeholder={what === "scenes" ? "Scenes" : "Group"} autoComplete="off" onChange={(ev) => onName(ev.target.value)} />
      </label>
      {list.length > 8 && <label className="hm-find"><Search className="h-[18px] w-[18px]" aria-hidden /><input className="hm-field" value={q} placeholder="Search" aria-label="Search" onChange={(ev) => setQ(ev.target.value)} /></label>}
      <ul className="hm-list" aria-label={what === "scenes" ? "Scenes" : "Devices"}>
        {list.filter((e) => !want || `${e.name} ${roomName(e)}`.toLowerCase().includes(want)).map((e) => {
          const key = keyOf(e);
          return (
            <li key={key}>
              <label className="hm-li cursor-pointer">
                <Round e={e} />
                <span className="hm-grow"><span className="nm">{e.name}</span><span className="st">{[roomName(e) || NO_ROOM, what === "scenes" ? "" : says(e)].filter(Boolean).join(", ")}</span></span>
                <input type="checkbox" className="mr-2 h-5 w-5 shrink-0 accent-[var(--text)]" checked={ticked.includes(key)} onChange={() => tick(key)} aria-label={e.name} />
              </label>
            </li>
          );
        })}
      </ul>
      {ticked.length >= MAX_ITEMS && <p className="hm-muted text-[13px]">That's as many as one widget holds.</p>}
    </>
  );
}
