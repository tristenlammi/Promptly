/**
 * The projects of the person's computers, for the list: each computer that was opened on this
 * device before has one quiet connection, over which its own app says what there is. What was
 * heard last is kept, so that a computer that is off can still say what it has. The desktop
 * app does the same for the other computers (`app/ui/src/features/there/store.ts`).
 */
import { create } from "zustand";

import { refreshAccessToken } from "@/api/client";
import type { AsleepComputer, OpenComputer } from "@/api/computerModels";
import { useAuthStore } from "@/store/authStore";

import { lastComputer } from "./computers";
import { Connection, socketUrl, type Asking, type Why, type Ways } from "./connection";
import { deviceKey, deviceName, gather, type Vouch } from "./device";
import { readArranged, type Arranged, type Project, type Thread } from "./standing";

/** `new`: this device has to be let in there first. `shut`: it is on, but doesn't let its projects be opened. */
export type Standing = "new" | "connecting" | "on" | "off" | "shut" | "trouble";

export interface Computer {
  id: string;
  name: string;
  page: string | null;
  standing: Standing;
  why: Why | null;
  /** Since when it is off; 0 when that is not known. */
  since: number;
  projects: Project[];
  threads: Record<string, Thread>;
  arranged: Arranged;
  loaded: boolean;
}

export interface AtTheDoor extends Asking {
  /** The computer it asks at. */
  at: string;
}

interface Store {
  computers: Computer[];
  asking: AtTheDoor | null;
  /** This device, on its way in somewhere. */
  knock: { computer: string; code: string | null; why: Why | null } | null;
}

export const useFar = create<Store>(() => ({ computers: [], asking: null, knock: null }));

const change = (id: string, to: Partial<Computer>) => useFar.setState((s) => ({ computers: s.computers.map((c) => (c.id === id ? { ...c, ...to } : c)) }));
const get = (id: string) => useFar.getState().computers.find((c) => c.id === id);

// ---- what is kept, for each person who signs in here

interface Kept {
  opened: string[];
  vouches: Vouch[];
  list: Record<string, Pick<Computer, "name" | "since" | "projects" | "arranged"> & { threads: Thread[] }>;
}
const MOST_THREADS = 300;
const place = () => `promptly.projects.known.${useAuthStore.getState().user?.id ?? ""}`;

function kept(): Kept {
  try {
    const k = JSON.parse(localStorage.getItem(place()) ?? "null") as Partial<Kept> | null;
    // Before there was a list, one computer was remembered: the one opened last.
    if (!k) return { opened: [lastComputer()].filter((c): c is string => !!c), vouches: [], list: {} };
    return { opened: k.opened ?? [], vouches: gather([], k.vouches), list: k.list ?? {} };
  } catch {
    return { opened: [], vouches: [], list: {} };
  }
}

function keep(to: Partial<Kept>): void {
  try {
    localStorage.setItem(place(), JSON.stringify({ ...kept(), ...to }));
  } catch {
    /* a private window, or full: then it is asked for again */
  }
}

let writing: number | undefined;
function keepList(): void {
  window.clearTimeout(writing);
  writing = window.setTimeout(keepNow, 2000);
}

function keepNow(): void {
  window.clearTimeout(writing);
  const { computers } = useFar.getState();
  if (!computers.length) return;
  const list: Kept["list"] = {};
  for (const c of computers) {
    if (!c.projects.length) continue;
    const threads = Object.values(c.threads).sort((a, b) => b.updated_at - a.updated_at);
    list[c.id] = { name: c.name, since: c.since, projects: c.projects, arranged: c.arranged, threads: threads.slice(0, MOST_THREADS) };
  }
  keep({ list });
}

// Who signs out leaves no names of projects behind. That this device was let in stays: it says nothing.
useAuthStore.subscribe((s, was) => {
  if (!was.user || s.user) return;
  window.clearTimeout(writing);
  for (const l of [...lines.values()]) l.end();
  stopKnocking();
  try {
    const name = `promptly.projects.known.${was.user.id}`;
    const k = JSON.parse(localStorage.getItem(name) ?? "null") as Kept | null;
    if (k) localStorage.setItem(name, JSON.stringify({ ...k, list: {} }));
  } catch {
    /* nothing was kept */
  }
  useFar.setState({ computers: [], asking: null, knock: null });
});

/** What every connection of this device is made with. */
export const ways = (computer: string): Pick<Ways, "url" | "computer" | "name" | "key" | "token" | "vouches" | "vouched"> => ({
  url: socketUrl(),
  computer,
  name: deviceName(),
  key: deviceKey,
  token: async (fresh) => (fresh ? await refreshAccessToken() : useAuthStore.getState().accessToken),
  vouches: () => kept().vouches,
  vouched: (more) => {
    const k = kept();
    keep({ vouches: gather(k.vouches, more), opened: [computer, ...k.opened.filter((c) => c !== computer)].slice(0, 40) });
  },
});

// ---- the connections

/** Trying again by itself would only get the same answer: the person has to want in. */
export const LET_IN_FIRST = new Set<Why>(["unknown", "removed", "proof", "denied", "later"]);
const CALL_MS = 30_000;
const LATER_MS = 60_000;

const lines = new Map<string, Line>();

class Line {
  private line: Connection | null = null;
  private asked = new Map<number, { done(v: unknown): void; no(): void; timer: number }>();
  private next = 1;
  private tries = 0;
  private again: number | undefined;
  private over = false;

  constructor(private readonly id: string) {
    this.connect();
  }

  connect(): void {
    window.clearTimeout(this.again);
    if (this.over || (this.line && this.line.stand.is !== "closed")) return;
    const line: Connection = new Connection({
      ...ways(this.id),
      ask: false,
      door: (asking) => {
        const now = useFar.getState().asking;
        if (asking) useFar.setState({ asking: { ...asking, at: this.id } });
        else if (now?.at === this.id) useFar.setState({ asking: null });
      },
      stand: (s) => {
        if (this.over || line !== this.line) return;
        if (s.is === "open") {
          this.tries = 0;
          // Not every word the agents say: only what the list shows of it.
          line.onlyList();
          void this.load();
        } else if (s.is === "closed") this.closed(s.why);
      },
      heard: (text) => this.heard(text),
    });
    this.line = line;
  }

  /** The person is back: a connection that only looks alive is found out, and one that waits to try again does so now. */
  wake(): void {
    if (this.line?.stand.is === "closed") this.connect();
    else this.line?.check();
  }

  answer(asking: Asking, yes: boolean): void {
    void this.line?.answer(asking, yes);
  }

  end(): void {
    this.over = true;
    lines.delete(this.id);
    window.clearTimeout(this.again);
    this.let_go();
    this.line?.end("ended");
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const n = this.next++;
    return new Promise((done, no) => {
      this.asked.set(n, { done, no: () => no(new Error(method)), timer: window.setTimeout(() => this.settle(n)?.no(), CALL_MS) });
      this.line?.say(JSON.stringify({ id: n, method, params }));
    });
  }

  private settle(n: number) {
    const a = this.asked.get(n);
    this.asked.delete(n);
    window.clearTimeout(a?.timer);
    return a;
  }

  private let_go(): void {
    for (const n of [...this.asked.keys()]) this.settle(n)?.no();
    if (useFar.getState().asking?.at === this.id) useFar.setState({ asking: null });
  }

  private closed(why: Why): void {
    this.let_go();
    if (LET_IN_FIRST.has(why)) {
      this.end();
      change(this.id, { standing: "new", why });
    } else if (why === "off") {
      this.end();
      change(this.id, { standing: "shut", why });
    } else if (why === "insecure" || why === "signed_out") {
      change(this.id, { standing: "trouble", why });
    } else {
      const busy = why === "busy";
      if (busy || get(this.id)?.standing === "on") change(this.id, { standing: busy ? "trouble" : "connecting", why });
      const wait = busy ? LATER_MS : Math.min(15_000, 700 * 2 ** this.tries++);
      this.again = window.setTimeout(() => this.connect(), wait);
    }
  }

  private async load(): Promise<void> {
    try {
      const [p, t, s] = (await Promise.all([this.call("projects.list"), this.call("threads.list", { project_id: null, include_archived: false }), this.call("settings.get")])) as [{ projects: Project[] }, { threads: Thread[] }, { ui?: { projects?: unknown } | null }];
      change(this.id, { projects: p.projects, threads: Object.fromEntries(t.threads.map((x) => [x.id, x])), arranged: readArranged(s.ui?.projects), standing: "on", why: null, loaded: true });
      keepList();
    } catch {
      // The connection went meanwhile, and is made again; or it answers and won't say.
      if (this.line?.stand.is === "open") change(this.id, { standing: "trouble", why: "slow" });
    }
  }

  private heard(text: string): void {
    let msg: { id?: unknown; result?: unknown; error?: unknown; event?: unknown; data?: unknown };
    try {
      msg = JSON.parse(text) as typeof msg;
    } catch {
      return;
    }
    if (typeof msg.id === "number") {
      const a = this.settle(msg.id);
      if (msg.error) a?.no();
      else a?.done(msg.result ?? {});
      return;
    }
    const threads = get(this.id)?.threads ?? {};
    if (msg.event === "projects.changed") change(this.id, { projects: (msg.data as { projects: Project[] }).projects });
    else if (msg.event === "settings.changed") change(this.id, { arranged: readArranged((msg.data as { ui?: { projects?: unknown } | null }).ui?.projects) });
    else if (msg.event === "thread.updated" || msg.event === "thread.deleted") {
      const t = msg.data as Thread & { thread_id?: string };
      const rest = { ...threads };
      if (msg.event === "thread.deleted") delete rest[t.thread_id ?? ""];
      else if (t.archived) delete rest[t.id];
      else rest[t.id] = t;
      change(this.id, { threads: rest });
    } else return;
    keepList();
  }
}

/** A project's own icon, as an address for a picture. Kept while the page is open. */
const icons = new Map<string, Promise<string | null>>();
export function iconOf(computer: string, p: Project): Promise<string | null> {
  const line = lines.get(computer);
  if (!p.icon || !line) return Promise.resolve(null);
  const name = `${computer} ${p.id} ${p.icon}`;
  let got = icons.get(name);
  if (!got) {
    got = line.call("projects.icon", { project_id: p.id }).then((r) => {
      const data = (r as { data?: unknown }).data;
      // A picture, and nothing that leads elsewhere.
      return typeof data === "string" && data.startsWith("data:image/") ? data : null;
    });
    icons.set(name, got);
    got.catch(() => icons.delete(name));
  }
  return got;
}

export const wakeAll = (): void => lines.forEach((l) => l.wake());

export function answerDoor(yes: boolean): void {
  const asking = useFar.getState().asking;
  if (!asking) return;
  lines.get(asking.at)?.answer(asking, yes);
  useFar.setState({ asking: null });
}

/** The server says which computers there are. */
export function apply(open: OpenComputer[], asleep: AsleepComputer[]): void {
  const before = useFar.getState().computers;
  const k = kept();
  const blank = { page: null, why: null, since: 0, projects: [], threads: {}, arranged: readArranged(null), loaded: false };
  const was = (id: string): Omit<Computer, "id" | "name" | "standing"> => {
    const l = k.list[id];
    return before.find((c) => c.id === id) ?? (l ? { ...blank, since: l.since, projects: l.projects, arranged: readArranged(l.arranged), threads: Object.fromEntries(l.threads.map((t) => [t.id, t])) } : blank);
  };
  const computers: Computer[] = open.map((c) => {
    const old = before.find((b) => b.id === c.id);
    const known = k.opened.includes(c.id) && !(old?.standing === "new" && old.why);
    return { ...was(c.id), id: c.id, name: c.name, page: c.page, standing: !known ? "new" : lines.has(c.id) && old ? old.standing : "connecting", why: known ? null : (old?.why ?? null), since: Date.now() };
  });
  for (const c of asleep) computers.push({ ...was(c.id), id: c.id, name: c.name, standing: c.seen === null ? "shut" : "off", why: null, since: c.seen ? Date.parse(c.seen) || 0 : was(c.id).since });
  useFar.setState({ computers });
  const on = new Set(computers.filter((c) => c.standing !== "new" && c.standing !== "off" && c.standing !== "shut").map((c) => c.id));
  for (const [id, l] of [...lines]) if (!on.has(id)) l.end();
  for (const id of on) if (!lines.has(id)) lines.set(id, new Line(id));
}

/** Projects was put away: nothing is asked of anybody any more. */
export function rest(): void {
  if (useAuthStore.getState().user) keepNow();
  for (const l of [...lines.values()]) l.end();
  stopKnocking();
  useFar.setState({ computers: [], asking: null, knock: null });
}

// ---- being let in

let knocking: Connection | null = null;

/** The person wants in there. Where a yes was given before, no matter at which computer, it opens at once. */
export function letIn(computer: string): void {
  stopKnocking();
  useFar.setState({ knock: { computer, code: null, why: null } });
  const line: Connection = new Connection({
    ...ways(computer),
    ask: true,
    stand: (s) => {
      if (line !== knocking) return;
      if (s.is === "asking") useFar.setState({ knock: { computer, code: s.code, why: null } });
      else if (s.is === "closed") {
        knocking = null;
        useFar.setState({ knock: { computer, code: null, why: s.why } });
      } else if (s.is === "open") {
        // An older app there says no words for this device, but let it in all the same.
        const k = kept();
        if (!k.opened.includes(computer)) keep({ opened: [computer, ...k.opened] });
        knocking = null;
        line.end("ended");
        useFar.setState({ knock: null });
        change(computer, { standing: "connecting", why: null });
        if (!lines.has(computer)) lines.set(computer, new Line(computer));
      }
    },
    heard: () => {},
  });
  knocking = line;
}

export function stopKnocking(): void {
  const line = knocking;
  knocking = null;
  line?.end("ended");
  if (useFar.getState().knock) useFar.setState({ knock: null });
}

// ---- for the list

/** The computers to list: those that are on first, and of those the one used last. One without projects has no place in it. */
export function listed(computers: Computer[]): Computer[] {
  const last = lastComputer();
  const rank = (c: Computer) => (c.standing === "off" || c.standing === "shut" ? 4 : c.standing === "new" ? 2 : 0) + (c.id === last ? 0 : 1);
  return computers.filter((c) => c.projects.length > 0 || c.standing === "new").sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
