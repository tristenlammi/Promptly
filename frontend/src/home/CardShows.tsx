import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Battery, Check, ChevronLeft, ChevronRight, CircleSlash, DoorClosed, Droplets, Lightbulb, Lock, Search, Siren, Speaker, Thermometer, Wind, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { homeApi, type Home, type HomeEntity, type RoomPick, type Shows } from "@/api/home";
import { Sheet } from "@/components/shared/Sheet";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { find, NO_ROOM, pickable, speakersOf, type Widget } from "./board/layout";
import { says } from "./board/Tile";
import { Toggle } from "./controls/parts";
import { Round } from "./icons";
import { byKind, isEntrance, isZone, keyOf } from "./kinds";
import { HOMES_KEY, look } from "./live";
import { ASK_OWNER } from "./roles";
import { fits, gauge, markOf, QUIET_WORDS, roomShows, shownIn, showsOf, insideTemp, warnsAbout, type Warning } from "./shows";

/**
 * "What this card shows", opened by tapping a card while customising: each
 * of its values, and the exact device it comes from, picked by name out of
 * what's really there. A room's numbers are a fact about the home: one
 * choice for everyone, made by whoever looks after it. What a person's own
 * widget shows (one device, one speaker) is theirs, and saved with their page.
 */

export type Card = { room: string } | { rooms: string[] } | { top: true } | { own: Widget };
type View = RoomPick | "lights" | "doors" | "warns" | "own" | null;

const PICKS: { what: RoomPick; name: string; ask: string; icon: LucideIcon }[] = [
  { what: "temp", name: "Temperature", ask: "Choose a sensor", icon: Thermometer },
  { what: "hum", name: "Humidity", ask: "Choose a sensor", icon: Droplets },
  { what: "speaker", name: "Speaker", ask: "Choose a speaker", icon: Speaker },
  { what: "air", name: "Air con", ask: "Choose one", icon: Wind },
];
const NAMES: Record<Exclude<View, null>, string> = { temp: "Temperature", hum: "Humidity", speaker: "Speaker", air: "Air con", lights: "Lights", doors: "Locks and doors", warns: "What it warns about", own: "Which one" };

/** The choice as it will be, so a switch moves under the finger. */
export function chosenIn(shows: Shows, area: string, what: string, value: string | null | string[]): Shows {
  const was = (area ? shows.rooms[area] : shows.home) as unknown as Record<string, unknown> & { chosen: string[]; several: string[] };
  if (!was || value === null) return shows;
  const now = Array.isArray(value) ? { ...was, [what]: value } : { ...was, [what]: value || null, chosen: [...was.chosen.filter((c) => c !== what), what], several: was.several.filter((c) => c !== what) };
  return (area ? { ...shows, rooms: { ...shows.rooms, [area]: now } } : { ...shows, home: now }) as Shows;
}

export function CardShows({ home, card, onClose, onOwn }: { home: Home; card: Card | null; onClose: () => void; /** One of the person's own widgets points at another device. */ onOwn: (id: string, key: string | undefined) => void }) {
  const [last, setLast] = useState<Card | null>(card);
  const [room, setRoom] = useState<string | null>(null);
  const [view, setView] = useState<View>(null);
  useEffect(() => {
    if (!card) return;
    setLast(card);
    setRoom(null);
    setView(null);
  }, [card]);
  const it = card ?? last;
  if (!it) return null;
  const top = "top" in it;
  const own = "own" in it ? it.own : null;
  const area = "room" in it ? it.room : top ? "" : room;
  const name = area ? home.areas.find((a) => a.id === area)?.name : top ? "The top of the page" : "";
  const back = view && !own ? () => setView(null) : "rooms" in it && room ? () => setRoom(null) : null;
  let body: ReactNode;
  if (own) body = <OwnOne home={home} w={own} onPick={(key) => { onOwn(own.id, key); onClose(); }} />;
  else if ("rooms" in it && !room) body = <Rooms home={home} ids={it.rooms} onPick={setRoom} />;
  else body = <Values key={area ?? ""} home={home} area={area ?? ""} view={view} onView={setView} />;
  return (
    <Sheet
      open={card !== null}
      onClose={onClose}
      size="sm"
      title={
        <span className="hm flex items-center gap-1">
          {back && <button type="button" className="hm-rb plain -my-2 -ml-3" aria-label="Back" onClick={back}><ChevronLeft className="h-5 w-5" aria-hidden /></button>}
          <span className="min-w-0 leading-tight">
            <span className="block truncate">{view ? NAMES[view] : "What this card shows"}</span>
            {name && <span className="block truncate text-[13.5px] font-normal text-[var(--text-muted)]">{name}</span>}
          </span>
        </span>
      }
    >
      <div className="hm hm-stack pb-2">{card && body}</div>
    </Sheet>
  );
}

function Rooms({ home, ids, onPick }: { home: Home; ids: string[]; onPick: (id: string) => void }) {
  return (
    <ul className="hm-list" aria-label="Rooms">
      {home.areas.filter((a) => ids.includes(a.id)).map((a) => <li key={a.id}><button type="button" className="hm-li" onClick={() => onPick(a.id)}><span className="hm-grow nm">{a.name}</span><ChevronRight className="h-[18px] w-[18px] text-[var(--text-muted)]" aria-hidden /></button></li>)}
    </ul>
  );
}

function Line({ icon: Icon, name, line, ask, disabled, onPick }: { icon: LucideIcon; name: string; line: string; /** Nobody has chosen, and it could be several. */ ask?: boolean; disabled: boolean; onPick: () => void }) {
  return (
    <li>
      <button type="button" className="hm-li" disabled={disabled} onClick={onPick}>
        <span className="hm-ic"><Icon width={18} height={18} aria-hidden /></span>
        <span className="hm-grow"><span className="nm">{name}</span><span className={ask ? "st !font-medium !text-[var(--text)]" : "st"}>{line}</span></span>
        {!disabled && <ChevronRight className="h-[18px] w-[18px] shrink-0 text-[var(--text-muted)]" aria-hidden />}
      </button>
    </li>
  );
}

const some = (list: HomeEntity[], out: Set<string>, all: string) => {
  const n = list.filter((e) => !out.has(e.id)).length;
  return n === list.length ? all : n === 0 ? "None" : `${n} of ${list.length}`;
};

function Values({ home, area, view, onView }: { home: Home; area: string; view: View; onView: (v: View) => void }) {
  const qc = useQueryClient();
  const box = home.boxes[0];
  const from = area ? roomShows(home, area) : showsOf(home);
  const save = useMutation({
    mutationFn: (v: { what: string; value: string | null | string[] }) => homeApi.choose(home.id, box.id, { area, ...v }),
    onMutate: ({ what, value }) => qc.setQueryData<Home[]>(HOMES_KEY, (old) => old?.map((h) => (h.id === home.id ? { ...h, shows: chosenIn(h.shows, area, what, value) } : h))),
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't change that. Try again.")),
    onSettled: () => look(qc, home.id),
  });
  const pick = (what: RoomPick) => (value: string | null) => {
    save.mutate({ what, value });
    onView(null);
  };
  const off = !home.can_manage || !box;
  const lights = home.entities.filter((e) => e.domain === "light" && (!area || e.area === area)).sort(byKind);
  const doors = home.entities.filter((e) => e.domain === "lock" || isEntrance(e)).sort(byKind);
  const warns = home.entities.filter((e) => warnsAbout(e) !== null);
  const outs = (k: "lights_out" | "doors_out" | "quiet") => new Set<string>(((from as unknown as Record<string, unknown>)[k] as string[] | undefined) ?? []);
  const flip = (k: "lights_out" | "doors_out" | "quiet") => (e: HomeEntity, on: boolean) => {
    const now = outs(k);
    if (on) now.delete(e.id);
    else now.add(e.id);
    save.mutate({ what: k, value: [...now] });
  };

  if (view === "temp" || view === "hum" || view === "speaker" || view === "air") {
    const now = (from as unknown as Record<string, string | null>)[view] ?? null;
    return <PickOne home={home} area={area} what={view} now={from.several.includes(view) ? undefined : now} chosen={from.chosen.includes(view)} onPick={pick(view)} />;
  }
  if (view === "lights") {
    return <Several home={home} list={lights} out={outs("lights_out")} fixed={area ? undefined : (e) => (e.apart ? "Left out of its room" : null)} say={area ? "The room's lamp and slider switch these. A new light joins by itself." : "These are counted at the top, and switched by “All off”. A new light joins by itself."} onFlip={flip("lights_out")} />;
  }
  if (view === "doors") return <Several home={home} list={doors} out={outs("doors_out")} say="“Locked” at the top is about these. A new lock or door joins by itself." onFlip={flip("doors_out")} />;
  if (view === "warns") return <Warns home={home} list={warns} out={outs("quiet")} onFlip={flip("quiet")} />;

  const line = (what: RoomPick, ask: string): string => {
    if (from.several.includes(what)) return ask;
    if (what === "speaker" || what === "air") {
      const id = roomShows(home, area)[what];
      const e = markOf(home, area, what);
      return e ? `${e.name}, ${says(e)}` : id ? "The one chosen isn't in this home any more" : "Nothing";
    }
    const s = area ? shownIn(home, area, what) : insideTemp(home);
    if (!s) return "Nothing";
    if (!s.e) return "The one chosen isn't in this home any more";
    return s.silent ? `${s.e.name} isn't answering` : `${s.e.name}, ${s.says}`;
  };
  const rows = PICKS.filter((p) => (area || p.what === "temp") && home.entities.some((e) => fits(p.what, e)));
  return (
    <>
      <p className="hm-muted -mt-2 text-[14px]">{off ? ASK_OWNER : "The same for everyone in this home."}</p>
      <ul className="hm-list" aria-label="What this card shows">
        {rows.map((p) => <Line key={p.what} icon={p.icon} name={p.name} line={line(p.what, p.ask)} ask={from.several.includes(p.what)} disabled={off} onPick={() => onView(p.what)} />)}
        {lights.length > 0 && <Line icon={Lightbulb} name="Lights" line={some(lights, new Set([...outs("lights_out"), ...(area ? [] : lights.filter((e) => e.apart).map((e) => e.id))]), area ? "All of them" : "All of them, in every room")} disabled={off} onPick={() => onView("lights")} />}
        {!area && doors.length > 0 && <Line icon={Lock} name="Locks and doors" line={some(doors, outs("doors_out"), "All of them")} disabled={off} onPick={() => onView("doors")} />}
        {!area && warns.length > 0 && <Line icon={Siren} name="Warns about" line={some(warns, outs("quiet"), "Every door, alarm and battery")} disabled={off} onPick={() => onView("warns")} />}
      </ul>
    </>
  );
}

// ------------------------------------------------------------------ one device

function PickOne({ home, area, what, now, chosen, onPick }: { home: Home; area: string; what: RoomPick; /** Undefined: nobody chose, and it could be several. */ now: string | null | undefined; chosen: boolean; onPick: (id: string | null) => void }) {
  const list = home.entities.filter((e) => fits(what, e));
  const reads = (e: HomeEntity) => (what === "temp" || what === "hum" ? gauge(what, e) || "Not answering" : says(e));
  return (
    <>
      <Choices home={home} area={area} list={list} now={now} reads={reads} nothing onPick={(e) => onPick(e?.id ?? "")} />
      {chosen && <button type="button" className="hm-link self-center" onClick={() => onPick(null)}>Put it back as it came</button>}
    </>
  );
}

/** A plain list to pick one from: what it's called, where it is, what it says right now. This room's first. */
function Choices({ home, area, list, now, reads, nothing, onPick }: { home: Home; area: string; list: HomeEntity[]; now: string | null | undefined; reads: (e: HomeEntity) => string; nothing?: boolean; onPick: (e: HomeEntity | null) => void }) {
  const [q, setQ] = useState("");
  const rooms = useMemo(() => new Map(home.areas.map((a) => [a.id, a.name])), [home.areas]);
  const where = (e: HomeEntity) => (e.area && rooms.get(e.area)) || NO_ROOM;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = list
    .filter((e) => words.every((w) => `${e.name} ${where(e)}`.toLowerCase().includes(w)))
    .sort((a, b) => Number(b.area === area && !!area) - Number(a.area === area && !!area) || where(a).localeCompare(where(b)) || a.name.localeCompare(b.name));
  return (
    <>
      {list.length > 6 && <label className="hm-find"><Search className="h-[18px] w-[18px]" aria-hidden /><input className="hm-field" value={q} placeholder="Search" aria-label="Search" autoComplete="off" onChange={(e) => setQ(e.target.value)} /></label>}
      <div className="hm-list" role="radiogroup" aria-label="Pick one">
        {nothing && !q && (
          <button type="button" role="radio" aria-checked={now === null} className="hm-li" onClick={() => onPick(null)}>
            <span className="hm-ic"><CircleSlash width={18} height={18} aria-hidden /></span><span className="hm-grow nm">Nothing</span>{now === null && <Check className="mr-1 h-5 w-5 shrink-0" aria-hidden />}
          </button>
        )}
        {hits.map((e) => (
          <button key={keyOf(e)} type="button" role="radio" aria-checked={now === e.id} className="hm-li" onClick={() => onPick(e)}>
            <Round e={e} />
            <span className="hm-grow"><span className="nm">{e.name}</span><span className="st">{where(e)}{isZone(e) ? ", one zone" : ""}</span></span>
            <span className="hm-num shrink-0 font-medium">{reads(e)}</span>
            {now === e.id && <Check className="mr-1 h-5 w-5 shrink-0" aria-hidden />}
          </button>
        ))}
        {hits.length === 0 && <p className="hm-muted px-4 py-3">Nothing called “{q.trim()}” here.</p>}
      </div>
    </>
  );
}

/** A widget of the person's own: another device, or (music) whatever is playing. */
function OwnOne({ home, w, onPick }: { home: Home; w: Widget; onPick: (key: string | undefined) => void }) {
  const music = w.type === "music";
  const now = find(home, w.key);
  return (
    <>
      <p className="hm-muted -mt-2 text-[14px]">Only on your page.</p>
      {music && (
        <div className="hm-list">
          <button type="button" className="hm-li" aria-pressed={!w.key} onClick={() => onPick(undefined)}>
            <span className="hm-ic"><Speaker width={18} height={18} aria-hidden /></span><span className="hm-grow"><span className="nm">Whatever is playing</span></span>{!w.key && <Check className="mr-1 h-5 w-5 shrink-0" aria-hidden />}
          </button>
        </div>
      )}
      <Choices home={home} area={now?.area ?? ""} list={music ? speakersOf(home) : pickable(home)} now={now?.id} reads={(e) => (music ? "" : says(e))} onPick={(e) => e && onPick(keyOf(e))} />
    </>
  );
}

// ------------------------------------------------------------------ several

function Several({ home, list, out, say, fixed, onFlip }: { home: Home; list: HomeEntity[]; out: Set<string>; say: string; /** Why this one can't be put back here. */ fixed?: (e: HomeEntity) => string | null; onFlip: (e: HomeEntity, on: boolean) => void }) {
  const rooms = new Map(home.areas.map((a) => [a.id, a.name]));
  return (
    <>
      <p className="hm-muted -mt-2 text-[14px]">{say}</p>
      <ul className="hm-list" aria-label="What counts">
        {list.map((e) => {
          const why = fixed?.(e) ?? null;
          return (
            <li key={keyOf(e)} className="hm-li">
              <Round e={e} />
              <span className="hm-grow"><span className="nm">{e.name}</span><span className="st">{why ?? [says(e), (e.area && rooms.get(e.area)) || ""].filter(Boolean).join(", ")}</span></span>
              <Toggle on={!out.has(e.id) && !why} label={e.name} disabled={!!why} onFlip={() => onFlip(e, out.has(e.id))} />
            </li>
          );
        })}
      </ul>
    </>
  );
}

const KINDS: [Warning, string, LucideIcon][] = [["door", "Unlocked or open", DoorClosed], ["danger", "Smoke, gas and water", Siren], ["battery", "Low batteries", Battery]];

/** What the headline speaks up about: everything, until someone says "not this one" and means it. */
function Warns({ home, list, out, onFlip }: { home: Home; list: HomeEntity[]; out: Set<string>; onFlip: (e: HomeEntity, on: boolean) => void }) {
  const [ask, setAsk] = useState<string | null>(null);
  const rooms = new Map(home.areas.map((a) => [a.id, a.name]));
  return (
    <>
      <p className="hm-muted -mt-2 text-[14px]">New locks, alarms and batteries are in by themselves.</p>
      {KINDS.map(([kind, name]) => {
        const these = list.filter((e) => warnsAbout(e) === kind).sort((a, b) => a.name.localeCompare(b.name));
        if (these.length === 0) return null;
        return (
          <section key={kind} aria-label={name}>
            <h3>{name}</h3>
            <ul className="hm-list">
              {these.map((e) => (
                <li key={keyOf(e)}>
                  <div className="hm-li">
                    <Round e={e} />
                    <span className="hm-grow"><span className="nm">{e.name}</span><span className="st">{[says(e), (e.area && rooms.get(e.area)) || ""].filter(Boolean).join(", ")}</span></span>
                    <Toggle on={!out.has(e.id)} label={`Warn about ${e.name}`} onFlip={() => (out.has(e.id) ? onFlip(e, true) : setAsk(ask === e.id ? null : e.id))} />
                  </div>
                  {ask === e.id && (
                    <div className="hm-ask m-2.5 !mt-0" role="alertdialog" aria-label={`Stop warning about ${e.name}?`}>
                      <p><b className="font-semibold">Stop warning about {e.name}?</b> {QUIET_WORDS[kind]}</p>
                      <div className="two">
                        <button type="button" className="hm-btn" onClick={() => setAsk(null)}>Keep it</button>
                        <button type="button" className="hm-btn bad" onClick={() => { onFlip(e, false); setAsk(null); }}>Stop warning</button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}
