import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AudioLines, Check, ChevronRight, Plus, SlidersHorizontal, Square, Volume2 } from "lucide-react";

import { authApi } from "@/api/auth";
import { todayApi, type TodayData } from "@/api/today";
import { useInFrame } from "@/components/frame/dockState";
import { BriefSettingsButton, Brief } from "@/components/today/Brief";
import { Board, type BoardTile } from "@/components/today/Board";
import { beginTiles, useInstallTile, useJoiningTile, useRecentTile, useSetupTile } from "@/components/today/extras";
import { merged, ordered } from "@/components/today/layout";
import { useReadMyDay } from "@/components/today/ReadMyDay";
import { suggestionsTile } from "@/components/today/Suggestions";
import { tilesOf } from "@/components/today/tiles";
import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { EmptyState } from "@/components/shared/EmptyState";
import { Skeleton } from "@/components/shared/Skeleton";
import { ToggleRow } from "@/components/shared/Toggle";
import { Tooltip } from "@/components/shared/Tooltip";
import { needsYou, useBell } from "@/hooks/useBell";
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
  { key: "rooms", label: "Rooms" },
  { key: "mail", label: "Mail" },
  { key: "meds", label: "Medication" },
  { key: "photos", label: "On this day" },
  { key: "notes", label: "Notes" },
  { key: "habits", label: "Habits" },
  { key: "recent", label: "Go on with" },
  { key: "nutrition", label: "Macros" },
  { key: "health", label: "Body & Health" },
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
const labelOf = (key: string) => SECTIONS.find((x) => x.key === key)?.label ?? key;

type Layout = { today_hidden?: string[]; today_order?: string[]; today_wide?: string[] };
let saves = 0;

/** The person's own board: what is taken off, the order, and which tiles are
 *  wider ("tasks") or narrower ("-events") than they come. */
function useTodayLayout() {
  const settings = useAuthStore((st) => st.user?.settings);
  const patchSettings = useAuthStore((st) => st.patchSettings);
  const setUser = useAuthStore((st) => st.setUser);
  const hidden = new Set(settings?.today_hidden ?? []);
  const widths = settings?.today_wide ?? [];
  const order = ordered(KEYS, settings?.today_order ?? []);
  const wide = (key: string) => (widths.includes(key) ? true : widths.includes(`-${key}`) ? false : undefined);
  const save = async (patch: Layout) => {
    const before: Layout = { today_hidden: settings?.today_hidden, today_order: settings?.today_order, today_wide: settings?.today_wide };
    patchSettings(patch);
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
  const setWide = (key: string, on: boolean) => save({ today_wide: [...widths.filter((k) => k !== key && k !== `-${key}`), on ? key : `-${key}`] });
  return { hidden, order, wide, save, setWide };
}

/** ``start``: under the search box of a new tab in Promptly for Windows (``StartPage``). */
export function TodayBody({ data, editing, onEdit, start = false }: { data: TodayData; editing: boolean; onEdit: (on: boolean) => void; start?: boolean }) {
  const { hidden, order, wide, save, setWide } = useTodayLayout();
  const [first] = useState(() => !shownBefore);
  useEffect(() => void (shownBefore = true), []);
  const day = useReadMyDay();
  const [max, setMax] = useState(1158);

  const bell = useBell().data;
  const said = tilesOf(data, hidden, start, needsYou(bell?.lines ?? [], hidden.has("brief") ? [] : data.brief?.covers));
  const defs: Record<string, Omit<BoardTile, "key" | "label"> | undefined> = {
    ...said,
    suggestions: suggestionsTile(data),
    recent: useRecentTile(!hidden.has("recent")),
  };
  const setup = useSetupTile(!start);
  const joining = useJoiningTile(!start);
  const install = useInstallTile(!start && !joining);

  const shown = order.filter((k) => !hidden.has(k) && defs[k]);
  const brief = hidden.has("brief") ? null : (data.brief ?? null);
  const letters = brief?.lines.reduce((n, l) => n + l.parts.reduce((m, [w]) => m + w.length, 1), 0) ?? 0;
  const tiles: BoardTile[] = [
    { key: "brief", label: "Your day", w: 2, h: letters > 300 || (brief?.gaps.length ?? 0) > 1 ? 4 : 2, full: true, fixed: true, body: () => <Brief data={{ ...data, brief }} fresh={!shown.some((k) => said[k])} /> },
    ...(setup ? [{ key: "setup", label: "Finish setting up", ...setup }] : []),
    ...(joining ? [{ key: "joining", label: "Finish setting up", ...joining }] : []),
    ...shown.map((key) => ({ key, label: labelOf(key), ...defs[key]! })),
    ...(install ? [{ key: "install", label: "As an app", ...install }] : []),
    ...(start ? [] : beginTiles(shown.filter((k) => said[k]))),
  ];
  const p = data.progress;
  const hide = (key: string) => void save({ today_hidden: [...hidden, key] });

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
        {editing ? (
          <Button size="sm" variant="primary" leftIcon={<Check className="h-4 w-4" />} onClick={() => onEdit(false)}>
            Done
          </Button>
        ) : (
          <IconButton label="Customise" icon={SlidersHorizontal} onClick={() => onEdit(true)} />
        )}
      </header>
      {editing && <Tray data={data} there={(k) => !!defs[k]} hidden={hidden} start={start} save={save} />}
      <div className="pt-2.5">
        <Board
          tiles={tiles}
          wide={wide}
          editing={editing}
          first={first}
          // The ones that have nothing to show now keep their place among the others.
          onOrder={(keys) => void save({ today_order: merged(order, keys.filter((k) => KEYS.includes(k))) })}
          onWide={(key, on) => void setWide(key, on)}
          onRemove={hide}
          onMax={setMax}
        />
        {!shown.length && !editing && hidden.size > 5 && <p className="mt-6 text-center text-sm text-[var(--text-muted)]">Every tile is off. Customise brings them back.</p>}
      </div>
      {day.captions}
    </div>
  );
}

/** What isn't on the board, to put back with a press, and how the day is told. */
function Tray({ data, there, hidden, start, save }: { data: TodayData; there: (key: string) => boolean; hidden: Set<string>; start: boolean; save: (patch: Layout) => Promise<void> }) {
  const off = SECTIONS.filter((x) => hidden.has(x.key) && !(start && x.key === "voice"));
  const waiting = SECTIONS.filter((x) => !hidden.has(x.key) && !there(x.key) && x.key !== "glance" && !(start && x.key === "voice"));
  const toggle = (key: string) => void save({ today_hidden: hidden.has(key) ? [...hidden].filter((k) => k !== key) : [...hidden, key] });
  return (
    <section aria-label="Customise" className="motion-rise-in mx-auto mb-4 mt-2 w-full max-w-[1158px] rounded-[18px] border border-[var(--border)] bg-[var(--card)] px-4 py-3.5">
      <p className="text-sm text-[var(--text-muted)]">Drag a tile to move it. The board is yours only, and the same on every device.</p>
      {off.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Add a tile">
          {off.map((x) => (
            <button key={x.key} type="button" onClick={() => toggle(x.key)} aria-label={`Add ${x.label}`} className="ui-chip">
              <Plus className="h-3.5 w-3.5" />
              {x.label}
            </button>
          ))}
        </div>
      )}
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
      <Button size="sm" variant="ghost" onClick={() => void save({ today_hidden: [], today_order: [], today_wide: [] })} className="-ml-2 mt-2">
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
