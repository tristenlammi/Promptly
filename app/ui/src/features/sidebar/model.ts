import { isTouch } from "@/lib/touch";
import type { Project, ProviderInfo, Thread } from "@/protocol";
import { NOT_ORGANISED, type Organising } from "@/stores/organising";

/** Filters the person can switch on above the list. */
export interface Filters {
  query: string;
  running: boolean;
  unread: boolean;
  /** Show only archived threads (they are hidden otherwise). */
  archived: boolean;
}

export const NO_FILTERS: Filters = { query: "", running: false, unread: false, archived: false };

export function filtersActive(f: Filters): boolean {
  return f.running || f.unread || f.archived || f.query.trim() !== "";
}

/** Whether a thread passes the filters. Running and Unread are alternatives to each other. */
export function matchesFilters(t: Thread, f: Filters): boolean {
  if (f.archived !== t.archived) return false;
  const q = f.query.trim().toLowerCase();
  if (q && !t.title.toLowerCase().includes(q)) return false;
  if (f.running || f.unread) {
    if (!((f.running && t.status === "running") || (f.unread && t.unread))) return false;
  }
  return true;
}

/** One line of the flat list the sidebar draws (and moves through with the arrow keys). */
export type Row =
  /**
   * A project, which is also its Main chat: `main` is that thread when it is known and loaded.
   * `count` is how many rows are nested under it (none: no chevron), `expanded` whether they show.
   * `standing`: how the whole project stands, from all of its chats.
   */
  | { kind: "project"; key: string; project: Project; main: Thread | null; expanded: boolean; count: number; standing: Standing; pinned: boolean; archived: boolean }
  /** "Archived": how many projects are put away at the bottom, and whether they show. */
  | { kind: "archived-projects"; key: string; count: number; expanded: boolean }
  /** Another top-level thread of the project, nested under the project's row. */
  | { kind: "thread"; key: string; thread: Thread }
  /** A helper's own thread. `depth` 1: a helper of Main; 2: of a nested thread. `parentKey`: the row it hangs under. */
  | { kind: "helper"; key: string; thread: Thread; depth: 1 | 2; parentKey: string }
  /** "N finished": the helpers' threads of `parentId` that are folded away, and whether they are shown. */
  | { kind: "earlier"; key: string; parentId: string; count: number; expanded: boolean; depth: 1 | 2; parentKey: string };

/** A line of the whole list: a computer's name, or one of the rows above, and whose it is. */
export type Line = (Row & { there: string | null }) | { kind: "computer"; key: string; there: string | null; name: string; folded: boolean; waiting: number };

export const ROW_HEIGHT: Record<Line["kind"], number> = {
  computer: isTouch ? 52 : 44,
  project: isTouch ? 60 : 52,
  thread: isTouch ? 42 : 30,
  helper: isTouch ? 40 : 28,
  earlier: isTouch ? 36 : 24,
  "archived-projects": isTouch ? 44 : 36,
};

/** How a project stands, rolled up from its Main chat, its other chats and their helpers. */
export interface Standing {
  /** The threads waiting on the person, latest first. */
  waiting: Thread[];
  /** How many threads are at work. */
  running: number;
  /** The latest that failed: Main, or another one the person has not looked at since. */
  failed: Thread | null;
  /** Threads with something new to read, latest first. */
  unread: Thread[];
  /** Top-level chats beside Main. */
  chats: number;
  /** When anything last happened in it; 0 for a project without threads. */
  updated_at: number;
}

/**
 * Rolls a project's threads up into how it stands. Archived threads count for nothing. A thread
 * that waits only because one of its helpers does (the store marks both) is counted once, as
 * the helper: its thread is where the answer goes.
 */
export function projectStanding(threads: readonly Thread[], mainId: string | null): Standing {
  const live = threads.filter((t) => !t.archived).sort((a, b) => b.updated_at - a.updated_at);
  const asking = live.filter((t) => t.status === "needs_you");
  const askedThrough = new Set(asking.map((t) => t.helper?.of));
  return {
    waiting: asking.filter((t) => t.waits_for || !askedThrough.has(t.id)),
    running: live.filter((t) => t.status === "running").length,
    failed: live.find((t) => t.status === "failed" && (t.unread || t.id === mainId)) ?? null,
    unread: live.filter((t) => t.unread && t.status === "idle"),
    chats: live.filter((t) => !t.helper && t.id !== mainId).length,
    updated_at: live[0]?.updated_at ?? 0,
  };
}

/** What a thread is called in its project's one line: "Main", a helper's task, or its title. */
function calledIn(t: Thread, mainId: string | null): string {
  return t.id === mainId ? "Main" : helperTask(t);
}

export type StandingTone = "missing" | "waiting" | "failed" | "running" | "unread" | "idle";

/** A project's second line: the one thing most worth knowing about it, most pressing first. */
export function standingLine(p: Project, s: Standing): { tone: StandingTone; text: string } {
  const mainId = mainThreadId(p);
  if (!p.exists) return { tone: "missing", text: "Folder missing" };
  const ask = s.waiting[0];
  if (ask) return { tone: "waiting", text: s.waiting.length > 1 ? `${s.waiting.length} need you` : ask.id === mainId ? "Needs you" : `Needs you: ${helperTask(ask)}` };
  if (s.running > 0) return { tone: "running", text: s.running > 1 ? `${s.running} working` : "Working" };
  if (s.failed) return { tone: "failed", text: `Failed: ${calledIn(s.failed, mainId)}` };
  const news = s.unread[0];
  if (news) return { tone: "unread", text: s.unread.length > 1 ? `${s.unread.length} to read` : `To read: ${calledIn(news, mainId)}` };
  return { tone: "idle", text: s.chats > 0 ? `${s.chats} ${s.chats === 1 ? "chat" : "chats"}` : "Nothing running" };
}

/** How many of a thread's helpers are listed before the idle ones fold into "N earlier". */
export const HELPERS_SHOWN = 5;

/**
 * A thread's helpers as the list shows them, newest first: `shown` in the open, `earlier`
 * folded away (the archived ones, and the idle ones past the newest {@link HELPERS_SHOWN}).
 */
export function foldHelpers(helpers: readonly Thread[]): { shown: Thread[]; earlier: Thread[] } {
  const sorted = [...helpers].sort((a, b) => b.updated_at - a.updated_at);
  const shown: Thread[] = [];
  const earlier: Thread[] = [];
  sorted.forEach((t, i) => (t.archived || (t.status === "idle" && i >= HELPERS_SHOWN) ? earlier : shown).push(t));
  return { shown, earlier };
}

/** What a helper's thread is called in the list: its task, without the "<name>: " its title starts with. */
export function helperTask(t: Thread): string {
  const name = t.helper?.name;
  if (name && t.title.startsWith(`${name}: `)) return t.title.slice(name.length + 2);
  return t.title || t.helper?.task || "";
}

/** The id of a project's Main chat, if it has one. (Read with care: a project from an older engine has no `setup`.) */
export function mainThreadId(p: Project): string | null {
  return (p as Partial<Pick<Project, "setup">>).setup?.main_thread ?? null;
}

/**
 * Builds the list: one row per project (the pinned ones first, then most recently opened), and
 * nothing else until the person opens one up. A project's row is its Main chat, and says how the whole project stands.
 * Nested under an open one: Main's helpers, then the project's other top-level threads (latest update
 * first), each with its own helpers one level deeper. While a filter is on, a project is
 * listed when its Main or any nested chat matches (a search also matches the project's name),
 * and shows its matches whether or not it is open; a thread is a match when it or one of
 * its helpers is.
 *
 * With a `tab`, only that tab's projects; a search looks through all of them. Archived projects
 * are folded away at the bottom, unless something in one runs or waits: that is never hidden.
 *
 * `threads` may hold helpers' threads (`thread.helper`); `earlierOpen` says for which threads
 * the folded "N finished" helpers are shown.
 */
export function buildRows(input: {
  projects: Project[];
  threads: Thread[];
  filters: Filters;
  /** The projects whose chats show under them, by id. */
  open: Record<string, boolean>;
  earlierOpen?: Record<string, boolean>;
  organising?: Organising;
  tab?: string | null;
  archivedOpen?: boolean;
}): Row[] {
  const { projects, threads, filters, open, earlierOpen = {}, organising = NOT_ORGANISED, tab = null, archivedOpen = false } = input;
  const active = filtersActive(filters);
  const rows: Row[] = [];

  const byUpdate = (a: Thread, b: Thread) => b.updated_at - a.updated_at;
  const helpersOf = new Map<string, Thread[]>();
  for (const t of threads) {
    if (!t.helper) continue;
    const list = helpersOf.get(t.helper.of);
    if (list) list.push(t);
    else helpersOf.set(t.helper.of, [t]);
  }
  /** The helpers to draw under a thread: all that match while a filter is on, else the fold. */
  const helpersFor = (id: string): { shown: Thread[]; earlier: Thread[] } => {
    const all = helpersOf.get(id) ?? [];
    if (active) return { shown: all.filter((t) => matchesFilters(t, filters)).sort(byUpdate), earlier: [] };
    return foldHelpers(all);
  };

  const top = threads.filter((t) => !t.helper);
  const visible = top.filter((t) => matchesFilters(t, filters) || (active && helpersFor(t.id).shown.length > 0)).sort(byUpdate);

  const allOf = new Map<string, Thread[]>();
  for (const t of threads) {
    const list = allOf.get(t.project_id);
    if (list) list.push(t);
    else allOf.set(t.project_id, [t]);
  }
  const byProject = new Map<string, Thread[]>();
  for (const t of visible) {
    const list = byProject.get(t.project_id);
    if (list) list.push(t);
    else byProject.set(t.project_id, [t]);
  }

  const query = filters.query.trim().toLowerCase();
  const pushHelpers = (parent: Thread, depth: 1 | 2, parentKey: string, out: Row[]) => {
    const { shown, earlier } = helpersFor(parent.id);
    for (const h of shown) out.push({ kind: "helper", key: `h:${h.id}`, thread: h, depth, parentKey });
    if (earlier.length > 0) {
      const unfolded = !!earlierOpen[parent.id];
      out.push({ kind: "earlier", key: `x:${parent.id}`, parentId: parent.id, count: earlier.length, expanded: unfolded, depth, parentKey });
      if (unfolded) for (const h of earlier) out.push({ kind: "helper", key: `h:${h.id}`, thread: h, depth, parentKey });
    }
  };

  const { tabOf, pinned, archived } = organising;
  const pushProject = (p: Project, standing: Standing) => {
    const key = `p:${p.id}`;
    const mainId = mainThreadId(p);
    // Main as the row shows it: loaded, whatever the filters say (they decide only whether the row is listed).
    const main = (mainId ? top.find((t) => t.id === mainId && t.project_id === p.id) : undefined) ?? null;
    const others = (byProject.get(p.id) ?? []).filter((t) => t !== main);

    const nested: Row[] = [];
    if (main && (!active ? !main.archived : true)) pushHelpers(main, 1, key, nested);
    for (const t of others) {
      nested.push({ kind: "thread", key: `t:${t.id}`, thread: t });
      pushHelpers(t, 2, `t:${t.id}`, nested);
    }

    if (active) {
      // The row itself matches as its Main chat does; a search also finds it by the project's name.
      const byName = query !== "" && p.name.toLowerCase().includes(query) && !filters.running && !filters.unread && !filters.archived;
      const mainMatches = !!main && matchesFilters(main, filters);
      if (nested.length === 0 && !mainMatches && !byName) return;
    }
    const expanded = active || !!open[p.id];
    rows.push({ kind: "project", key, project: p, main, expanded, count: nested.length, standing, pinned: p.id in pinned, archived: p.id in archived });
    if (expanded) rows.push(...nested);
  };

  const byPin = (p: Project) => pinned[p.id] ?? Infinity;
  const listed = projects
    .filter((p) => query !== "" || !tab || tabOf[p.id] === tab)
    .sort((a, b) => (byPin(a) === byPin(b) ? b.last_opened_at - a.last_opened_at : byPin(a) - byPin(b)))
    .map((p) => ({ p, standing: projectStanding(allOf.get(p.id) ?? [], mainThreadId(p)) }));
  const away = listed.filter(({ p, standing }) => p.id in archived && standing.running === 0 && standing.waiting.length === 0);
  for (const { p, standing } of listed) if (!away.some((x) => x.p === p)) pushProject(p, standing);
  if (away.length > 0 && (query !== "" || !active)) {
    if (!active) rows.push({ kind: "archived-projects", key: "archived", count: away.length, expanded: archivedOpen });
    if (active || archivedOpen) {
      away.sort((a, b) => (archived[b.p.id] ?? 0) - (archived[a.p.id] ?? 0));
      for (const { p, standing } of away) pushProject(p, standing);
    }
  }
  return rows;
}

/** One computer's part of the list. */
export interface Part {
  /** The other computer's id; null for this one. */
  there: string | null;
  name: string;
  folded: boolean;
  /** How many chats there wait for the person. */
  waiting: number;
  rows: Row[];
}

/**
 * The whole list. The computers' names are there only while there is more than one to tell
 * apart, or the only one cannot be opened right now (`named`).
 */
export function joinParts(parts: Part[], named: boolean): Line[] {
  const heads = named || parts.length > 1;
  return parts.flatMap(({ there, name, folded, waiting, rows }) => {
    const own = there ? `c:${there}:` : "";
    const lines: Line[] = folded && heads ? [] : rows.map((r) => ({ ...r, key: own + r.key, ...("parentKey" in r ? { parentKey: own + r.parentKey } : {}), there }) as Line);
    return heads ? [{ kind: "computer", key: `c:${there ?? "here"}`, there, name, folded, waiting }, ...lines] : lines;
  });
}

/** The threads in the order the sidebar shows them (for next/previous), without repeats. */
export function threadOrder(rows: (Row | Line)[]): Thread[] {
  const out: Thread[] = [];
  for (const r of rows) {
    if (r.kind === "project") {
      if (r.main && !r.main.archived) out.push(r.main);
    } else if (r.kind === "thread" || r.kind === "helper") out.push(r.thread);
  }
  return out;
}

/** Why a provider cannot be picked, or null when it can. */
export function providerProblem(p: ProviderInfo): string | null {
  if (!p.installed) return "Not installed";
  if (p.problem) return p.problem;
  if (p.auth.status === "signed_out") return "Not signed in";
  return null;
}
