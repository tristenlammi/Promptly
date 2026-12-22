import { create } from "zustand";

/**
 * What the Files panel remembers for the session, per workspace: which folders are open,
 * which files are open as tabs, unsaved edits, and a pending "go to this line". It lives
 * outside the component so closing the right-panel tab or switching threads loses nothing.
 */

/** At most this many files are open as tabs; opening more closes the oldest clean one. */
export const MAX_TABS = 8;
const MAX_EXPANDED = 500;

export type PanelMode = "files" | "search";

/** An edit in progress: what the file held when editing began (or was last saved) and what is typed now. */
export interface Draft {
  base: string;
  text: string;
  /** The file uses Windows line endings; they are put back on save. */
  crlf: boolean;
}

export interface GotoRequest {
  path: string;
  line: number;
  nonce: number;
}

export interface WsMemory {
  expanded: string[];
  tabs: string[];
  active: string | null;
  mode: PanelMode;
  drafts: Record<string, Draft>;
  goto: GotoRequest | null;
  wrap: boolean;
  /** Bumped to ask the filter box to take focus. */
  focusFilter: number;
}

export const EMPTY_MEMORY: WsMemory = {
  expanded: [],
  tabs: [],
  active: null,
  mode: "files",
  drafts: {},
  goto: null,
  wrap: false,
  focusFilter: 0,
};

export const useFilesStore = create<{ byWs: Record<string, WsMemory> }>(() => ({ byWs: {} }));

export function useMemory(key: string): WsMemory {
  return useFilesStore((s) => s.byWs[key] ?? EMPTY_MEMORY);
}

export function getMemory(key: string): WsMemory {
  return useFilesStore.getState().byWs[key] ?? EMPTY_MEMORY;
}

function patch(key: string, fn: (m: WsMemory) => Partial<WsMemory>): void {
  useFilesStore.setState((s) => {
    const prev = s.byWs[key] ?? EMPTY_MEMORY;
    return { byWs: { ...s.byWs, [key]: { ...prev, ...fn(prev) } } };
  });
}

let nonce = 0;

export function isDirty(m: WsMemory, path: string): boolean {
  const d = m.drafts[path];
  return !!d && d.text !== d.base;
}

/** Opens a file as a tab (or switches to it), optionally at a line. */
export function openFileTab(key: string, path: string, line?: number): void {
  patch(key, (m) => {
    let tabs = m.tabs.includes(path) ? m.tabs : [...m.tabs, path];
    while (tabs.length > MAX_TABS) {
      const victim = tabs.find((t) => t !== path && t !== m.active && !isDirty(m, t));
      if (!victim) break;
      tabs = tabs.filter((t) => t !== victim);
    }
    const goto = line && line > 0 ? { path, line, nonce: ++nonce } : m.goto;
    return { tabs, active: path, goto };
  });
}

export function gotoLine(key: string, path: string, line: number): void {
  patch(key, () => ({ goto: { path, line, nonce: ++nonce } }));
}

export function setActive(key: string, path: string): void {
  patch(key, () => ({ active: path }));
}

/** Closes a tab and any edit state it has. The caller has already asked about unsaved changes. */
export function closeTab(key: string, path: string): void {
  patch(key, (m) => {
    const i = m.tabs.indexOf(path);
    if (i < 0) return {};
    const tabs = m.tabs.filter((t) => t !== path);
    const active = m.active === path ? (tabs[Math.min(i, tabs.length - 1)] ?? null) : m.active;
    const drafts = { ...m.drafts };
    delete drafts[path];
    return { tabs, active, drafts };
  });
}

export function toggleExpanded(key: string, path: string, open?: boolean): void {
  patch(key, (m) => {
    const has = m.expanded.includes(path);
    const want = open ?? !has;
    if (want === has) return {};
    return { expanded: want ? [...m.expanded, path].slice(-MAX_EXPANDED) : m.expanded.filter((p) => p !== path) };
  });
}

/** Opens every folder above a path, so the file shows in the tree. */
export function expandAll(key: string, dirs: string[]): void {
  patch(key, (m) => {
    const add = dirs.filter((d) => d && !m.expanded.includes(d));
    return add.length ? { expanded: [...m.expanded, ...add].slice(-MAX_EXPANDED) } : {};
  });
}

export function setMode(key: string, mode: PanelMode): void {
  patch(key, () => ({ mode }));
}

export function setWrap(key: string, wrap: boolean): void {
  patch(key, () => ({ wrap }));
}

export function requestFilterFocus(key: string): void {
  patch(key, (m) => ({ mode: "files", focusFilter: m.focusFilter + 1 }));
}

/** The filter box took focus as asked. */
export function clearFilterFocus(key: string): void {
  patch(key, () => ({ focusFilter: 0 }));
}

export function setDraft(key: string, path: string, draft: Draft | null): void {
  patch(key, (m) => {
    const drafts = { ...m.drafts };
    if (draft) drafts[path] = draft;
    else delete drafts[path];
    return { drafts };
  });
}

export function hasUnsaved(): boolean {
  return Object.values(useFilesStore.getState().byWs).some((m) => Object.keys(m.drafts).some((p) => isDirty(m, p)));
}

/** For tests: forget everything. */
export function resetFilesStore(): void {
  useFilesStore.setState({ byWs: {} });
}
