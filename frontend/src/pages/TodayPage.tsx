import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AudioLines, Check, ChevronRight, Plus, SlidersHorizontal, Square, Undo2, Volume2 } from "lucide-react";

import { authApi } from "@/api/auth";
import type { TodayHome } from "@/api/home";
import { todayApi, type TodayData } from "@/api/today";
import { useInFrame } from "@/components/frame/dockState";
import { BriefSettingsButton, Brief } from "@/components/today/Brief";
import { Board, type BoardTile } from "@/components/board/Board";
import { beginningTile, useOfferTile } from "@/components/today/Beginning";
import { beginTiles, useInstallTile, useRecentTile, useSetupTile } from "@/components/today/extras";
import { inOrder, write, type Grid, type Limits, type Saved, type Screen } from "@/components/board/grid";
import { merged, ordered } from "@/components/board/layout";
import { useReadMyDay } from "@/components/today/ReadMyDay";
import { suggestionsTile } from "@/components/today/Suggestions";
import { namedIn, WAITING_MARK, waitingTile, withoutNamed } from "@/components/today/Waiting";
import { AppMark } from "@/components/today/parts";
import { tilesOf } from "@/components/today/tiles";
import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { EmptyState } from "@/components/shared/EmptyState";
import { Skeleton } from "@/components/shared/Skeleton";
import { Tile } from "@/components/shared/Tile";
import { ToggleRow } from "@/components/shared/Toggle";
import { Tooltip } from "@/components/shared/Tooltip";
import { needsYou, useBell } from "@/hooks/useBell";
import { FromHome, homeTiles } from "@/home/today/tiles";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

/**
 * The board: Promptly's first page (``/today``). The day in a few sentences,
 * and a living tile for every app that has something to say. A tile opens its
 * app, and the everyday things (tick, log, take, join) are done right here.
 *
 * It lies under every other page (``components/frame/Frame.tsx``), scrolls in
 * ``#board``, and is one backend call (``/api/today``).
 */

const QUERY_KEY = ["today"];

function longDate(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
}

export function useToday() {
  return useQuery({
    queryKey: QUERY_KEY,
    queryFn: todayApi.get,
    // Often enough that a dose coming due shows without a reload. While a model
    // is still wording the brief, a little sooner.
    refetchInterval: (q) => (q.state.data?.brief?.pending ? 4_000 : 60_000),
    refetchOnWindowFocus: true,
    // The board is taken away while a page covers it: it has to be there at once again.
    gcTime: Infinity,
  });
}

/** The tiles come in one by one the first time, not on every way back. */
let shownBefore = false;
/** Where the board was scrolled to, for the way back. */
let scrolledTo = 0;

export function TodayPage() {
  const { data, isLoading, isError, refetch } = useToday();
  const [editing, setEditing] = useState(false);
  const inFrame = useInFrame();
  const [scroller, setScroller] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!scroller || !data) return;
    scroller.scrollTop = scrolledTo;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it is there
  }, [scroller, !data]);

  return (
    <main
      ref={setScroller}
      id="board"
      tabIndex={-1}
      aria-label="Your board"
      onScroll={(e) => (scrolledTo = e.currentTarget.scrollTop)}
      className={cn("promptly-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden outline-none", !inFrame && "h-[100dvh]")}
    >
      <div className="flex min-h-full flex-col px-[14px] pb-[calc(var(--dock-room,0px)+14px)] pt-[calc(env(safe-area-inset-top,0px)+10px)] md:px-7 md:pt-3.5">
        {data ? (
          <TodayBody data={data} editing={editing} onEdit={setEditing} />
        ) : isLoading ? (
          <Loading />
        ) : isError ? (
          <EmptyState className="m-auto" title="Your board couldn't load" action={<Button onClick={() => void refetch()}>Try again</Button>} />
        ) : null}
      </div>
    </main>
  );
}

/** In the shape of what comes. */
function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading your day" className="mx-auto w-full max-w-[1158px] pt-[46px]">
      <div className="board !grid-cols-2 min-[1100px]:!grid-cols-4">
        <div className="col-span-2 row-span-2 space-y-3 px-2 pt-2">
          <Skeleton className="h-6 w-56" />
          <Skeleton className="h-6 w-full max-w-md" />
          <Skeleton className="h-6 w-2/3 max-w-xs" />
        </div>
        <Skeleton className="row-span-2 !rounded-[24px]" />
        <Skeleton className="row-span-2 !rounded-[24px]" />
        <Skeleton className="col-span-2 row-span-4 !rounded-[24px]" />
        <Skeleton className="row-span-3 !rounded-[24px]" />
        <Skeleton className="row-span-3 !rounded-[24px]" />
      </div>
    </div>
  );
}

/** Every tile the board can show, in the order it comes in. */
const SECTIONS: { key: string; label: string }[] = [
  { key: "attention", label: "Needs you" },
  { key: "weather", label: "Weather" },
  { key: "suggestions", label: "Suggestions" },
  { key: "events", label: "Calendar" },
  { key: "tasks", label: "Tasks" },
  { key: "voice", label: "Talking now" },
  { key: "waiting", label: "Waiting for you" },
  { key: "rooms", label: "Rooms" },
  { key: "mail", label: "Mail" },
  { key: "meds", label: "Medication" },
  { key: "photos", label: "On this day" },
  { key: "notes", label: "Notes" },
  { key: "habits", label: "Habits" },
  { key: "recent", label: "Go on with" },
  { key: "nutrition", label: "Macros" },
  { key: "health", label: "Health" },
  { key: "workout", label: "Workout" },
  { key: "meals", label: "Today's meals" },
  { key: "budget", label: "Budget" },
  { key: "coming", label: "Coming up" },
  { key: "learn", label: "Study" },
  { key: "study", label: "Flashcards" },
  { key: "trip", label: "Next trip" },
  { key: "maps", label: "Getting there" },
  { key: "porch", label: "Porch" },
  { key: "people", label: "People" },
  { key: "journal", label: "Journal" },
  { key: "work", label: "Workspaces" },
  { key: "forms", label: "Forms" },
  { key: "passwords", label: "Passwords" },
  { key: "automations", label: "AI tasks" },
  { key: "glance", label: "At a glance" },
  { key: "discover", label: "More for your board" },
];
const KEYS = SECTIONS.map((x) => x.key);
/** What the day asks for: first on a board nobody arranged. */
const EARLY = ["attention", "weather", "suggestions", "events", "tasks"];
const labelOf = (key: string) => SECTIONS.find((x) => x.key === key)?.label ?? key;

/** How small and how large a tile may be made, in cells (three to a column),
 *  where that isn't three by two up to twelve by ten. */
const SMALL: Partial<Limits> = { w: 2, mostW: 6, mostH: 4 };
const LIST: Partial<Limits> = { w: 2 };
const LIMITS: Record<string, Partial<Limits>> = {
  brief: { w: 4 },
  weather: SMALL,
  learn: SMALL,
  study: SMALL,
  journal: SMALL,
  passwords: SMALL,
  tasks: LIST,
  waiting: LIST,
  mail: LIST,
  notes: LIST,
  rooms: LIST,
  recent: LIST,
  meals: LIST,
  coming: LIST,
  people: LIST,
  forms: LIST,
  workout: LIST,
  automations: LIST,
  glance: LIST,
  photos: { w: 2 },
  habits: { w: 2 },
  budget: { w: 2, mostW: 9, mostH: 6 },
  trip: { w: 2, mostW: 9, mostH: 6 },
  health: { h: (w) => (w > 5 ? 3 : 2), mostH: 8 },
  nutrition: { h: 3, mostH: 7 },
  suggestions: { mostH: 6 },
};

/** A tile the person put somewhere stays there when it has nothing to say. The
 *  ones that come and go (a call, a trip) leave their place free until then. */
const QUIET: Record<string, { app: string; words: string; to: string }> = {
  suggestions: { app: "suggestions", words: "Nothing new. What I notice comes here.", to: "" },
  events: { app: "calendar", words: "A clear day.", to: "/calendar" },
  tasks: { app: "tasks", words: "Nothing due today.", to: "/apps/tasks" },
  waiting: { app: "", words: "Nobody is waiting.", to: "" },
  rooms: { app: "rooms", words: "Nothing new.", to: "/rooms/" },
  mail: { app: "mail", words: "Nothing new.", to: "/mail" },
  meds: { app: "health", words: "Nothing to take now.", to: "/apps/health" },
  notes: { app: "notes", words: "Pin a note and it stays here.", to: "/notes" },
  habits: { app: "habits", words: "Nothing for today.", to: "/apps/habits" },
  nutrition: { app: "macros", words: "Nothing logged yet.", to: "/apps/macros" },
  health: { app: "health", words: "Nothing new.", to: "/apps/health" },
  workout: { app: "workout", words: "A rest day.", to: "/apps/workout" },
  meals: { app: "recipes", words: "Nothing planned for today.", to: "/apps/recipes" },
  budget: { app: "budget", words: "Nothing new.", to: "/apps/budget" },
  coming: { app: "calendar", words: "Nothing in the next days.", to: "/calendar" },
  photos: { app: "photos", words: "No photos from this day.", to: "/photos" },
  recent: { app: "", words: "What you open comes here.", to: "" },
};

type Layout = { today_hidden?: string[]; today_order?: string[]; today_wide?: string[]; today_grid?: Partial<Record<Screen, Saved[Screen] | null>>; today_home?: TodayHome[] };
let saves = 0;

/** The person's own board: what is taken off, the order, and which tiles are
 *  wider ("tasks") or narrower ("-events") than they come. */
function useTodayLayout() {
  const settings = useAuthStore((st) => st.user?.settings);
  const patchSettings = useAuthStore((st) => st.patchSettings);
  const setUser = useAuthStore((st) => st.setUser);
  const hidden = new Set(settings?.today_hidden ?? []);
  const widths = settings?.today_wide ?? [];
  const homes = settings?.today_home ?? [];
  const order = ordered(KEYS, settings?.today_order ?? []);
  const wide = (key: string) => (widths.includes(key) ? true : widths.includes(`-${key}`) ? false : undefined);
  const save = async (patch: Layout) => {
    const before = { today_hidden: settings?.today_hidden, today_order: settings?.today_order, today_wide: settings?.today_wide, today_grid: settings?.today_grid, today_home: settings?.today_home };
    const grids = patch.today_grid && Object.fromEntries(Object.entries({ ...settings?.today_grid, ...patch.today_grid }).filter(([, g]) => g));
    patchSettings({ ...patch, today_grid: grids ?? settings?.today_grid } as Partial<NonNullable<typeof settings>>);
    const mine = ++saves;
    try {
      const user = await authApi.updatePreferences(patch);
      // The answer to an earlier change would undo the later ones on the screen.
      if (mine === saves) setUser(user);
    } catch (err) {
      patchSettings(before);
      toast.error(apiErrorMessage(err, "Couldn't save your board."));
    }
  };
  /** As it is now, to go back to. */
  const now = (): Layout => ({
    today_hidden: settings?.today_hidden ?? [],
    today_order: settings?.today_order ?? [],
    today_wide: widths,
    today_grid: { wide: null, narrow: null, phone: null, ...settings?.today_grid },
    today_home: homes,
  });
  return { hidden, order, wide, saved: settings?.today_grid, homes, save, now };
}

/** ``start``: under the search box of a new tab in Promptly for Windows (``StartPage``). */
export function TodayBody({ data, editing, onEdit, start = false }: { data: TodayData; editing: boolean; onEdit: (on: boolean) => void; start?: boolean }) {
  const { hidden, order, wide, saved, homes, save, now } = useTodayLayout();
  const [first] = useState(() => !shownBefore);
  useEffect(() => void (shownBefore = true), []);
  const day = useReadMyDay();
  const [max, setMax] = useState(1158);

  const bell = useBell().data;
  // Who the board says is waiting isn't said again as something new.
  const named = hidden.has("waiting") ? new Set<string>() : namedIn(data);
  const said = tilesOf(withoutNamed(data, named), hidden, start, needsYou(bell?.lines ?? [], hidden.has("brief") ? [] : data.brief?.covers).filter((l) => !l.keys.some((k) => named.has(k)) && !(l.about === "mail" && [...named].some((k) => k.startsWith("mail:")))));
  const defs: Record<string, Omit<BoardTile, "key" | "label"> | undefined> = {
    ...said,
    waiting: waitingTile(data),
    suggestions: suggestionsTile(data),
    recent: useRecentTile(!hidden.has("recent")),
  };
  const setup = useSetupTile(!start);
  const beginning = start ? null : data.beginning;
  const offer = useOfferTile(start ? undefined : data.offers);
  const install = useInstallTile(!start && !beginning && !offer);

  // What a tile was before each change made since Customise was opened.
  const [steps, setSteps] = useState<Layout[]>([]);
  const wasEditing = useRef(editing);
  if (wasEditing.current !== editing) {
    wasEditing.current = editing;
    if (steps.length) setSteps([]);
  }
  const change = (patch: Layout) => {
    setSteps((all) => [...all.slice(-30), now()]);
    return save(patch);
  };
  const undo = () => {
    const last = steps[steps.length - 1];
    if (!last) return;
    setSteps(steps.slice(0, -1));
    void save(last);
  };
  const last = useRef(undo);
  last.current = undo;
  useEffect(() => {
    if (!editing) return;
    const press = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== "z" || (e.target as HTMLElement).closest("input, textarea")) return;
      e.preventDefault();
      last.current();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, [editing]);

  const placed = new Set(Object.values(saved ?? {}).flatMap((g) => Object.keys(g ?? {})));
  const quiet = (k: string) => placed.has(k) && k !== "brief" && (editing || (QUIET[k] && !(k === "suggestions" && !data.suggestions)));
  const shown = order.filter((k) => !hidden.has(k) && (defs[k] ?? quiet(k)));
  const brief = hidden.has("brief") ? null : (data.brief ?? null);
  const letters = brief?.lines.reduce((n, l) => n + l.parts.reduce((m, [w]) => m + w.length, 1), 0) ?? 0;
  const tileOf = (key: string): BoardTile => ({ key, label: labelOf(key), limits: LIMITS[key], ...(defs[key] ?? quietTile(key)) });
  // The cards of a home come after what the day asks for.
  const early = shown.slice(0, shown.filter((k) => EARLY.includes(k)).length);
  const hide = (key: string) => void change(homes.some((t) => t.id === key) ? { today_home: homes.filter((t) => t.id !== key) } : { today_hidden: [...hidden, key] });
  const tiles: BoardTile[] = [
    { key: "brief", label: "Your day", w: 2, h: letters > 300 || (brief?.gaps.length ?? 0) > 1 ? 4 : 2, full: true, hugs: true, limits: LIMITS.brief, body: () => <Brief data={{ ...data, brief }} fresh={!shown.some((k) => said[k])} /> },
    ...(setup ? [{ key: "setup", label: "Finish setting up", ...setup }] : []),
    ...(beginning ? [{ key: "beginning", label: "Make yourself at home", ...beginningTile(beginning) }] : []),
    ...(offer ? [{ key: "offer", label: "Something to set up", ...offer }] : []),
    ...early.map(tileOf),
    ...homeTiles(homes, (id) => hide(id)),
    ...shown.slice(early.length).map(tileOf),
    ...(install ? [{ key: "install", label: "As an app", ...install }] : []),
    ...(start ? [] : beginTiles(shown.filter((k) => said[k]), !!beginning)),
  ];
  const p = data.progress;
  const arrange = (screen: Screen, grid: Grid) => {
    const keep = Object.fromEntries(Object.entries(grid).filter(([k]) => KEYS.includes(k) || k === "brief" || homes.some((t) => t.id === k)));
    // A screen nobody arranged goes by the order of the one somebody did.
    void change({ today_grid: { [screen]: write(keep) }, today_order: merged(order, inOrder(keep).filter((k) => KEYS.includes(k))) });
  };

  return (
    <div className={cn("w-full", !start && "board-mid")}>
      <header className="mx-auto flex h-9 w-full items-center gap-1 pl-2" style={{ maxWidth: max }}>
        <p className="min-w-0 flex-1 truncate text-sm text-[var(--text-muted)]">
          {longDate(data.date)}
          {p && p.total > 0 && <span className="max-sm:sr-only">, {p.done === p.total ? "all done" : `${p.done} of ${p.total} done`}</span>}
        </p>
        {!start && !editing && (
          <>
            <Tooltip label="Talk to Promptly" shortcut="Ctrl Shift Space">
              <Link to="/chat?talk=1" aria-label="Talk to Promptly" className="ui-ib ui-reach">
                <AudioLines className="h-[18px] w-[18px]" />
              </Link>
            </Tooltip>
            <span data-testid="read-my-day" className="contents">
              <IconButton label={day.playing ? "Stop reading your day" : "Read me my day"} icon={day.playing ? Square : Volume2} active={day.playing || day.fetching} onClick={day.start} />
            </span>
          </>
        )}
        {editing && <IconButton label="Undo" icon={Undo2} disabled={!steps.length} onClick={undo} />}
        {editing ? (
          <Button size="sm" variant="primary" leftIcon={<Check className="h-4 w-4" />} onClick={() => onEdit(false)}>
            Done
          </Button>
        ) : (
          <IconButton label="Customise" icon={SlidersHorizontal} onClick={() => onEdit(true)} />
        )}
      </header>
      {editing && <Tray data={data} there={(k) => !!defs[k]} hidden={hidden} homes={homes} start={start} save={change} />}
      <div className="pt-2.5">
        <Board
          tiles={tiles}
          wide={wide}
          saved={saved}
          editing={editing}
          first={first}
          onGrid={arrange}
          onRemove={hide}
          onMax={setMax}
        />
        {!shown.length && !homes.length && !editing && hidden.size > 5 && <p className="mt-6 text-center text-sm text-[var(--text-muted)]">Every tile is off. Customise brings them back.</p>}
      </div>
      {day.captions}
    </div>
  );
}

/** In the place of a tile that has nothing to say. */
function quietTile(key: string): Omit<BoardTile, "key" | "label"> {
  const q = QUIET[key];
  return {
    w: 1,
    h: 2,
    body: () => (
      <Tile mark={key === "waiting" ? WAITING_MARK : q?.app && q.app !== "suggestions" ? <AppMark app={q.app} /> : undefined} title={labelOf(key)} to={q?.to || undefined}>
        <p className="tl-second">{q?.words ?? "Shows when there is something to say."}</p>
      </Tile>
    ),
  };
}

/** What isn't on the board, to put back with a press, and how the day is told. */
function Tray({ data, there, hidden, homes, start, save }: { data: TodayData; there: (key: string) => boolean; hidden: Set<string>; homes: TodayHome[]; start: boolean; save: (patch: Layout) => Promise<void> }) {
  const off = SECTIONS.filter((x) => hidden.has(x.key) && !(start && x.key === "voice"));
  const waiting = SECTIONS.filter((x) => !hidden.has(x.key) && !there(x.key) && x.key !== "glance" && !(start && x.key === "voice"));
  const toggle = (key: string) => void save({ today_hidden: hidden.has(key) ? [...hidden].filter((k) => k !== key) : [...hidden, key] });
  return (
    <section aria-label="Customise" className="motion-rise-in mx-auto mb-5 mt-2 w-full max-w-[1158px] rounded-[18px] border border-[var(--border)] bg-[var(--card)] px-4 py-3.5">
      <p className="text-sm text-[var(--text-muted)]">
        <span className="[@media(pointer:coarse)]:hidden">Drag a tile to move it, and a corner to change its size.</span>
        <span className="hidden [@media(pointer:coarse)]:inline">Hold a tile to move it, and pull a corner to change its size.</span> Phones and computers each keep their own layout.
      </p>
      <div className="mt-3 flex flex-wrap gap-2 empty:hidden" role="group" aria-label="Add a tile">
        <FromHome list={homes} onChange={(today_home) => void save({ today_home })} />
        {off.map((x) => (
          <button key={x.key} type="button" onClick={() => toggle(x.key)} aria-label={`Add ${x.label}`} className="ui-chip">
            <Plus className="h-3.5 w-3.5" />
            {x.label}
          </button>
        ))}
      </div>
      {waiting.length > 0 && (
        <details className="group mt-3 text-sm text-[var(--text-muted)]">
          <summary className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1 rounded-[10px] hover:text-[var(--text)]">
            <ChevronRight className="h-3.5 w-3.5 transition group-open:rotate-90" />
            {waiting.length === 1 ? "One tile" : `${waiting.length} tiles`} with nothing to say now
          </summary>
          <div className="mt-2 flex flex-wrap gap-2">
            {waiting.map((x) => (
              <button key={x.key} type="button" onClick={() => toggle(x.key)} title="On. Press to turn it off" aria-label={`Turn ${x.label} off`} className="ui-chip" data-on="">
                <Check className="h-3.5 w-3.5" />
                {x.label}
              </button>
            ))}
          </div>
        </details>
      )}
      <div className="-mx-3 mt-2 grid md:grid-cols-2 md:gap-x-6">
        <div>
          <ToggleRow title="Your day in words" detail="The sentences at the top" checked={!hidden.has("brief")} onChange={() => toggle("brief")} />
          {data.brief_settings && !hidden.has("brief") && (
            <span className="block px-3 text-sm">
              <BriefSettingsButton settings={data.brief_settings} />
            </span>
          )}
        </div>
        {!start && <Morning data={data} />}
      </div>
      <Button size="sm" variant="ghost" onClick={() => void save({ today_hidden: [], today_order: [], today_wide: [], today_grid: { wide: null, narrow: null, phone: null } })} className="-ml-2 mt-2">
        Put it back as it came
      </Button>
    </section>
  );
}

/** The one morning push: on or off, and when. It lives in Tasks' settings when
 *  you have Tasks (so both places stay in step), else on your account. */
function Morning({ data }: { data: TodayData }) {
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const m = data.morning;
  const save = async (on: boolean, time: string, full?: boolean) => {
    setSaving(true);
    try {
      const next = await todayApi.setMorning(on, time, full);
      qc.setQueryData<TodayData>(QUERY_KEY, (old) => (old ? { ...old, morning: next } : old));
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't save that."));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div>
      <ToggleRow title="Morning summary" detail="One notification each morning: how much is on, and what's first" checked={m.on} disabled={saving} onChange={(on) => void save(on, m.time)} />
      {m.on && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 text-sm">
          <label className="flex items-center gap-2">
            At
            <input type="time" aria-label="Morning summary time" value={m.time} disabled={saving} onChange={(e) => e.target.value && void save(true, e.target.value)} className="ui-field !w-auto" />
          </label>
          <label className="flex min-h-9 items-center gap-2">
            <input type="checkbox" checked={Boolean(m.full)} disabled={saving} onChange={(e) => void save(true, m.time, e.target.checked)} />
            All of the sentences, also on a locked phone
          </label>
        </div>
      )}
    </div>
  );
}
