import { create } from "zustand";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Terminal, WorkspaceRef } from "@/protocol";
import { workspaceKey } from "@/stores/git";

/**
 * The tabs of the terminal drawer, kept outside the component: the drawer is mounted only
 * while open, but the terminals live in the engine, so what the person sees (which tab,
 * the names they gave) must survive the drawer closing. Names are session memory only.
 */
export interface TerminalTabsState {
  tabs: Record<string, Terminal[]>;
  active: Record<string, string | null>;
  /** Names the person gave tabs, by terminal id. */
  names: Record<string, string>;
  loading: Record<string, "loading" | "ready" | "error">;
  /** A sentence about the last failed list or open for a workspace (the 32-terminal limit...). */
  problem: Record<string, string | null>;
  /** The workspace the open drawer shows (null while it is closed). */
  current: WorkspaceRef | null;
  /** Bumped to ask the drawer to focus its terminal. */
  focusTick: number;
  /** Size of the last fit, used for the next terminal opened. */
  size: { cols: number; rows: number };
}

const initial = (): TerminalTabsState => ({
  tabs: {},
  active: {},
  names: {},
  loading: {},
  problem: {},
  current: null,
  focusTick: 0,
  size: { cols: 80, rows: 24 },
});

export const useTerminalStore = create<TerminalTabsState>(initial);

const set = useTerminalStore.setState;
const get = useTerminalStore.getState;

/** Terminals this app just opened: the shell may not have asked its start-up questions yet. */
const fresh = new Set<string>();
export function takeFresh(id: string): boolean {
  return fresh.delete(id);
}

export function setCurrent(ws: WorkspaceRef | null) {
  set({ current: ws });
}
export function setSize(cols: number, rows: number) {
  set({ size: { cols, rows } });
}
export function requestFocus() {
  set((s) => ({ focusTick: s.focusTick + 1 }));
}

function put<T>(rec: Record<string, T>, key: string, value: T): Record<string, T> {
  return { ...rec, [key]: value };
}

/** Reads the workspace's terminals from the engine, keeping the order and active tab we know. */
export async function loadTabs(ws: WorkspaceRef): Promise<void> {
  const key = workspaceKey(ws);
  set((s) => ({ loading: put(s.loading, key, s.tabs[key] ? "ready" : "loading") }));
  try {
    const { terminals } = await call("terminal.list", { workspace: ws });
    set((s) => {
      const known = s.tabs[key] ?? [];
      const byId = new Map(terminals.map((t) => [t.id, t]));
      const merged = [
        ...known.filter((t) => byId.has(t.id)).map((t) => byId.get(t.id)!),
        ...terminals.filter((t) => !known.some((k) => k.id === t.id)),
      ];
      const act = s.active[key];
      return {
        tabs: put(s.tabs, key, merged),
        active: put(s.active, key, act && byId.has(act) ? act : (merged[0]?.id ?? null)),
        loading: put(s.loading, key, "ready"),
        problem: put(s.problem, key, null),
      };
    });
  } catch (e) {
    set((s) => ({ loading: put(s.loading, key, "error"), problem: put(s.problem, key, errorMessage(e)) }));
  }
}

export interface OpenOptions {
  title?: string | null;
  command?: string | null;
}

/** Opens a terminal and makes it the active tab. Returns it, or null with `problem` set. */
export async function openTab(ws: WorkspaceRef, opts: OpenOptions = {}): Promise<Terminal | null> {
  const key = workspaceKey(ws);
  const { cols, rows } = get().size;
  try {
    const t = await call("terminal.open", {
      workspace: ws,
      cols,
      rows,
      title: opts.title ?? null,
      command: opts.command ?? null,
    });
    fresh.add(t.id);
    set((s) => ({
      tabs: put(s.tabs, key, [...(s.tabs[key] ?? []).filter((x) => x.id !== t.id), t]),
      active: put(s.active, key, t.id),
      loading: put(s.loading, key, "ready"),
      problem: put(s.problem, key, null),
    }));
    return t;
  } catch (e) {
    set((s) => ({ problem: put(s.problem, key, errorMessage(e)) }));
    return null;
  }
}

/** Ends the terminal and removes its tab (selecting a neighbour if it was active). */
export async function closeTab(ws: WorkspaceRef, id: string): Promise<void> {
  const key = workspaceKey(ws);
  const list = get().tabs[key] ?? [];
  const i = list.findIndex((t) => t.id === id);
  if (i < 0) return;
  const rest = list.filter((t) => t.id !== id);
  set((s) => ({
    tabs: put(s.tabs, key, rest),
    active: put(
      s.active,
      key,
      s.active[key] === id ? (rest[Math.min(i, rest.length - 1)]?.id ?? null) : (s.active[key] ?? null),
    ),
    problem: put(s.problem, key, null),
  }));
  fresh.delete(id);
  try {
    await call("terminal.close", { terminal_id: id });
  } catch {
    // Already gone (an exited terminal that timed out): the tab is removed either way.
  }
}

export function setActive(ws: WorkspaceRef, id: string) {
  set((s) => ({ active: put(s.active, workspaceKey(ws), id) }));
}

export function renameTab(id: string, name: string) {
  const n = name.trim();
  set((s) => {
    const names = { ...s.names };
    if (n) names[id] = n;
    else delete names[id];
    return { names };
  });
}

export function markExited(id: string, code: number | null) {
  set((s) => {
    const tabs: Record<string, Terminal[]> = {};
    for (const [k, list] of Object.entries(s.tabs)) {
      tabs[k] = list.map((t) => (t.id === id ? { ...t, exit_code: code ?? 0 } : t));
    }
    return { tabs };
  });
}

/** Moves the active tab by `delta` (wrapping). */
export function stepTab(ws: WorkspaceRef, delta: number) {
  const key = workspaceKey(ws);
  const list = get().tabs[key] ?? [];
  if (list.length < 2) return;
  const i = list.findIndex((t) => t.id === get().active[key]);
  const next = list[(i + delta + list.length) % list.length];
  if (next) setActive(ws, next.id);
}

export function resetTerminalStore() {
  fresh.clear();
  set(initial());
}
