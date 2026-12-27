import { useMemo } from "react";
import { create } from "zustand";
import { navigate, parseHash, useRoute } from "@/app/router";
import { SocketEngine, type EngineClient } from "@/lib/engine";
import { getShell, type PpAtTheDoor, type PpPlaces } from "@/lib/shell";
import type { Project, Thread } from "@/protocol";
import { asListed, lastUsedProject, readOrganising, type Organising } from "@/stores";
import { noticesOf } from "./notices";
import { there, ThereSocket } from "./socket";

/**
 * The projects of the person's other computers, for the list. Each computer that was opened from
 * here before has one quiet connection, over which its own engine says what there is; what was
 * last heard is kept, so that a computer that is off can still say what it has.
 */

/**
 * `new`: this computer has to be let in there first. `shut`: it is on, but does not let its
 * projects be opened. `trouble`: it answers, but not with its projects.
 */
export type Standing = "new" | "connecting" | "on" | "off" | "shut" | "trouble";

export interface Computer {
  id: string;
  name: string;
  /** Changes with the app there. */
  page: string | null;
  standing: Standing;
  /** Why it is not `on`, in the words of `pp-feed`. */
  why: string | null;
  /** Since when it is off; 0 when that is not known. */
  since: number;
  projects: Project[];
  threads: Record<string, Thread>;
  organising: Organising;
  /** What there is was heard at least once. */
  loaded: boolean;
}

export interface AtTheDoor extends PpAtTheDoor {
  /** The computer it asks at. */
  at: string;
  answer(yes: boolean): void;
}

interface Store {
  /** What this computer is called. */
  here: string;
  computers: Computer[];
  asking: AtTheDoor | null;
  /** What the frame shows now. */
  open: { computer: string; project: string | null; thread: string | null } | null;
  /** This computer, on its way in somewhere. */
  knock: { computer: string; code: string | null; why: string | null } | null;
  /** The computer that let this one in just now, and may be let in here. */
  back: string | null;
}

export const useThere = create<Store>(() => ({ here: "This computer", computers: [], asking: null, open: null, knock: null, back: null }));

const set = (id: string, change: Partial<Computer>) => useThere.setState((s) => ({ computers: s.computers.map((c) => (c.id === id ? { ...c, ...change } : c)) }));
const get = (id: string) => useThere.getState().computers.find((c) => c.id === id);

// ---- what is kept

const KEPT = "pp.there";
const MOST_THREADS = 400;
type Kept = Record<string, Pick<Computer, "name" | "since" | "projects" | "organising"> & { threads: Thread[] }>;

function kept(): Kept {
  try {
    const all = JSON.parse(localStorage.getItem(KEPT) ?? "{}") as Kept;
    return Object.fromEntries(Object.entries(all).filter(([, c]) => Array.isArray(c?.projects) && Array.isArray(c.threads)));
  } catch {
    return {};
  }
}

let writing: ReturnType<typeof setTimeout> | undefined;
function keep(soon = true) {
  clearTimeout(writing);
  const write = () => {
    const all: Kept = {};
    for (const c of useThere.getState().computers) {
      if (!c.projects.length) continue;
      const threads = Object.values(c.threads).sort((a, b) => b.updated_at - a.updated_at);
      all[c.id] = { name: c.name, since: c.since, projects: c.projects, organising: c.organising, threads: threads.slice(0, MOST_THREADS) };
    }
    try {
      localStorage.setItem(KEPT, JSON.stringify(all));
    } catch {
      // Full, or not to be had: then nothing is known of a computer that is off.
    }
  };
  if (soon) writing = setTimeout(write, 3000);
  else write();
}

// ---- the connections

/** Trying again by itself would only get the same answer. */
const LET_IN_FIRST = new Set(["unknown", "removed", "proof", "old", "denied", "later"]);
const LATER_MS = 60_000;

interface Line {
  engine: EngineClient;
  end(): void;
}
const lines = new Map<string, Line>();

/** For what only the computer itself can tell, such as a project's icon. */
export const engineOf = (computer: string): EngineClient | null => lines.get(computer)?.engine ?? null;

function connect(id: string) {
  if (lines.has(id)) return;
  let why = "lost";
  const now: { socket?: ThereSocket } = {};
  const Socket = class extends ThereSocket {
    constructor() {
      super(id, {
        closed: (w) => {
          why = w;
          gone();
        },
        door: (asking, answer) => {
          const now = useThere.getState().asking;
          if (asking) useThere.setState({ asking: { ...asking, at: id, answer } });
          else if (now?.at === id) useThere.setState({ asking: null });
        },
      });
      now.socket = this;
    }
  };
  const gone = () => useThere.setState((s) => (s.asking?.at === id ? { asking: null } : s));
  const engine = new SocketEngine("promptly:", { WebSocketImpl: Socket as unknown as typeof WebSocket });
  let again: ReturnType<typeof setTimeout> | undefined;

  const load = async () => {
    try {
      const [{ projects }, { threads }, settings] = await Promise.all([engine.call("projects.list", {}), engine.call("threads.list", { project_id: null, include_archived: false }), engine.call("settings.get", {})]);
      const ui = settings.ui as { projects?: unknown } | null;
      set(id, { projects, threads: Object.fromEntries(threads.map((t) => [t.id, t])), organising: readOrganising(ui?.projects), standing: "on", why: null, loaded: true });
      keep();
    } catch {
      // The connection went meanwhile, and is made again; or it answers and won't say.
      if (engine.state.status === "open") set(id, { standing: "trouble", why: "slow" });
    }
  };

  const offs = [
    engine.onState((s) => {
      if (s.status === "open") {
        // Not every word the agents say: only what the list shows of it.
        now.socket?.send(JSON.stringify({ door: { only: "list" } }));
        return void load();
      }
      if (s.status !== "closed" || lines.get(id)?.engine !== engine) return;
      if (LET_IN_FIRST.has(why)) {
        lines.get(id)?.end();
        set(id, { standing: "new", why });
      } else if (why === "off") {
        lines.get(id)?.end();
        set(id, { standing: "shut", why });
      } else if (why === "busy" || why === "signed_out") {
        engine.close();
        set(id, { standing: "trouble", why });
        again = setTimeout(() => engine.connect(), LATER_MS);
      } else if (get(id)?.standing === "on") set(id, { standing: "connecting", why });
    }),
    engine.on("projects.changed", ({ projects }) => {
      set(id, { projects });
      keep();
    }),
    engine.on("settings.changed", (settings) => set(id, { organising: readOrganising((settings.ui as { projects?: unknown } | null)?.projects) })),
    engine.on("thread.updated", (t) => {
      const threads = { ...get(id)?.threads, [t.id]: t };
      if (t.archived) delete threads[t.id];
      set(id, { threads });
      keep();
    }),
    engine.on("thread.deleted", ({ thread_id }) => {
      const threads = { ...get(id)?.threads };
      delete threads[thread_id];
      set(id, { threads });
    }),
    noticesOf(id, engine),
  ];
  lines.set(id, {
    engine,
    end: () => {
      clearTimeout(again);
      lines.delete(id);
      offs.forEach((off) => off());
      engine.close();
      gone();
    },
  });
  engine.connect();
}

// ---- which there are

/** What the shell says of the other computers; null: nobody is signed in any more. */
export function applyPlaces(places: PpPlaces | null): void {
  if (!places) {
    for (const l of [...lines.values()]) l.end();
    clearTimeout(writing);
    localStorage.removeItem(KEPT);
    useThere.setState({ computers: [], asking: null, open: null, knock: null, back: null });
    if (parseHash(location.hash).name === "there") navigate({ name: "home" }, { replace: true });
    return;
  }
  const before = useThere.getState().computers;
  const remembered = before.length ? {} : kept();
  const blank = { page: null, why: null, since: 0, projects: [], threads: {}, organising: readOrganising(null), loaded: false };
  const was = (id: string): Omit<Computer, "id" | "name" | "standing"> => {
    const k = remembered[id];
    return before.find((c) => c.id === id) ?? (k ? { ...blank, since: k.since, projects: k.projects, organising: readOrganising(k.organising), threads: Object.fromEntries(k.threads.map((t) => [t.id, t])) } : blank);
  };
  const computers: Computer[] = [];
  for (const c of places.computers) {
    const old = before.find((b) => b.id === c.id);
    const standing: Standing = !c.known ? "new" : lines.has(c.id) && old ? old.standing : "connecting";
    computers.push({ ...was(c.id), id: c.id, name: c.name, page: c.page, standing, why: standing === "new" ? (old?.why ?? null) : null, since: Date.now() });
  }
  for (const c of places.asleep) {
    const old = before.find((b) => b.id === c.id);
    const since = c.seen ? Date.parse(c.seen) || 0 : (old?.since ?? 0);
    computers.push({ ...was(c.id), id: c.id, name: c.name, standing: c.seen === null ? "shut" : "off", why: null, since });
  }
  // Without the server nothing is known of any: what was there is kept as it was last.
  if (!places.up) {
    const names = Object.fromEntries(Object.entries(remembered).map(([id, k]) => [id, k.name]));
    for (const [id, name] of [...before.map((c) => [c.id, c.name] as const), ...Object.entries(names)])
      if (!computers.some((c) => c.id === id)) computers.push({ ...was(id), id, name, standing: "off", why: "lost" });
  }
  useThere.setState({ computers, here: places.here });
  const on = new Set(places.computers.filter((c) => c.known).map((c) => c.id));
  for (const [id, l] of [...lines]) if (!on.has(id)) l.end();
  for (const id of on) {
    const line = lines.get(id);
    if (!line) connect(id);
    else if (line.engine.state.status === "closed") line.engine.connect();
  }
  if (places.up) keep();
}

/** Listens to the shell. Once, as the page starts; nothing in a shell that can't do it. */
export function followThere(): () => void {
  if (!getShell()?.promptly?.openThere) return () => {};
  let told = false;
  let over = false;
  const on = (e: WindowEventMap["pp-shell:there"]) => {
    told = true;
    applyPlaces(e.detail);
  };
  window.addEventListener("pp-shell:there", on);
  there("begin").then(
    (places) => !told && !over && applyPlaces(places as PpPlaces),
    () => {},
  );
  const leave = () => keep(false);
  window.addEventListener("pagehide", leave);
  return () => {
    over = true;
    window.removeEventListener("pp-shell:there", on);
    window.removeEventListener("pagehide", leave);
    for (const l of [...lines.values()]) l.end();
    useThere.setState({ computers: [], asking: null, open: null, knock: null, back: null });
  };
}

// ---- being let in

let knocking: number | null = null;

/** The person wants in there: goes to its place and asks. Where a yes was given before, no matter
 *  at which of their computers, it opens at once. */
export function letIn(computer: string): void {
  navigate({ name: "there", computer });
  stopKnocking();
  useThere.setState({ knock: { computer, code: null, why: null } });
  const mine = (): boolean => useThere.getState().knock?.computer === computer;
  let id: number | null = null;
  const opened = getShell()?.promptly?.openThere?.(computer, true, (said) => {
    if (!mine()) return;
    if ("asking" in said) useThere.setState({ knock: { computer, code: said.asking, why: null } });
    else if ("closed" in said) useThere.setState({ knock: { computer, code: null, why: said.closed } });
    else if ("open" in said) {
      // The list has a connection of its own, which the shell's word that it is known now starts.
      useThere.setState({ knock: null });
      void opened?.then((n) => there("close", { id: n }));
      if (said.open.met) void there("may_let_back", { computer }).then((may) => may === true && useThere.setState({ back: computer }));
    }
  });
  void opened?.then(
    (n) => {
      id = n;
      if (mine()) knocking = id;
      else void there("close", { id });
    },
    () => mine() && useThere.setState({ knock: { computer, code: null, why: "lost" } }),
  );
}

export function stopKnocking(): void {
  if (knocking !== null) void there("close", { id: knocking }).catch(() => {});
  knocking = null;
  useThere.setState({ knock: null });
}

// ---- for the list

export const threadsOf = (c: Computer): Thread[] => asListed(Object.values(c.threads), null, false, true);

/** Has it a place in the list? One without projects has not; of a new one that is not known yet. */
export const isListed = (c: Computer): boolean => c.projects.length > 0 || c.standing === "new";

const rank = (c: Computer) => (c.standing === "off" || c.standing === "shut" ? 2 : c.standing === "new" ? 1 : 0);

/** The computers to list: those that are on first. */
export function useListed(): Computer[] {
  const all = useThere((s) => s.computers);
  return useMemo(() => all.filter(isListed).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)), [all]);
}

export function useComputer(id: string | null): Computer | undefined {
  return useThere((s) => (id ? s.computers.find((c) => c.id === id) : undefined));
}

/** Which of the other computers a thread is on, as far as that is known. */
export const computerOfThread = (thread: string): string | null => useThere.getState().computers.find((c) => thread in c.threads)?.id ?? null;

/** What is open on another computer: from the address, and what the frame says of it. */
export function useOpenThere(): Store["open"] {
  const route = useRoute();
  const open = useThere((s) => s.open);
  const at = route.name === "there" ? route.at : undefined;
  const thread = at && "thread" in at ? at.thread : null;
  const project = useThere((s) => (route.name === "there" && thread ? (s.computers.find((c) => c.id === route.computer)?.threads[thread]?.project_id ?? null) : null));
  return useMemo(() => {
    if (route.name !== "there") return null;
    if (at && "project" in at) return { computer: route.computer, project: at.project, thread: open?.computer === route.computer && open.project === at.project ? open.thread : null };
    return { computer: route.computer, project, thread };
  }, [route, at, thread, project, open]);
}

/** The one to open when only the computer was chosen. */
export const firstProject = (c: Computer): Project | undefined => lastUsedProject(c.projects, c.organising.archived);
