import { useMemo } from "react";
import type { Project } from "@/protocol";
import { useProjectsStore } from "./projects";
import { updateSettings, useSettingsStore, useUiSetting } from "./settings";

/** A tab the person made to group projects by: "Work", "Personal". A project is in one, or in none. */
export interface ProjectTab {
  id: string;
  name: string;
}

/**
 * How the person arranged their projects. Kept in `Settings.ui.projects`: it is about the list,
 * not about the projects, whose folders and chats it never touches.
 */
export interface Organising {
  /** The tabs in the order shown. */
  tabs: ProjectTab[];
  /** Project id to tab id. Never names a tab that is gone. */
  tabOf: Record<string, string>;
  /** Project id to when it was pinned. */
  pinned: Record<string, number>;
  /** Project id to when it was archived. */
  archived: Record<string, number>;
}

export const NOT_ORGANISED: Organising = { tabs: [], tabOf: {}, pinned: {}, archived: {} };
export const TAB_NAME_MAX = 32;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function entries<T extends string | number>(v: unknown, type: "string" | "number"): Record<string, T> {
  return isObject(v) ? (Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === type)) as Record<string, T>) : {};
}

/** Reads what `Settings.ui.projects` holds, leaving out whatever is not as it should be. */
export function readOrganising(v: unknown): Organising {
  if (!isObject(v)) return NOT_ORGANISED;
  const tabs = (Array.isArray(v.tabs) ? v.tabs : [])
    .filter((t): t is Record<string, unknown> => isObject(t) && typeof t.id === "string" && typeof t.name === "string")
    .map((t) => ({ id: t.id as string, name: t.name as string }));
  const known = new Set(tabs.map((t) => t.id));
  return {
    tabs,
    tabOf: Object.fromEntries(Object.entries(entries<string>(v.tabOf, "string")).filter(([, tab]) => known.has(tab))),
    pinned: entries<number>(v.pinned, "number"),
    archived: entries<number>(v.archived, "number"),
  };
}

/** How the projects are arranged now. */
export function useOrganising(): Organising {
  const raw = useUiSetting<unknown>("projects", null);
  return useMemo(() => readOrganising(raw), [raw]);
}

export function getOrganising(): Organising {
  const ui = useSettingsStore.getState().settings?.ui;
  return readOrganising(isObject(ui) ? ui.projects : null);
}

const save = (projects: Record<string, unknown>, sidebar?: Record<string, unknown>) =>
  updateSettings({ ui: { projects, ...(sidebar ? { sidebar } : {}) } });

/** Shows one tab's projects; null shows all. */
export const showTab = (tab: string | null) => updateSettings({ ui: { sidebar: { tab } } });

export const pinProject = (id: string, on: boolean) => save({ pinned: { [id]: on ? Date.now() : null } });

export const archiveProject = (id: string, on: boolean) => save({ archived: { [id]: on ? Date.now() : null } });

/** Puts projects in a tab, or (null) in none. */
export const moveToTab = (ids: readonly string[], tab: string | null) => save({ tabOf: Object.fromEntries(ids.map((id) => [id, tab])) });

/** Makes a tab holding these projects (taking them out of any other), and shows it. */
export function addTab(name: string, ids: readonly string[]): Promise<void> {
  const tab = { id: `tab-${crypto.randomUUID().slice(0, 8)}`, name: name.trim() };
  return save({ tabs: [...getOrganising().tabs, tab], tabOf: Object.fromEntries(ids.map((id) => [id, tab.id])) }, { tab: tab.id });
}

/** Renames a tab and settles which projects are in it: `ids`, and no others. */
export function editTab(id: string, name: string, ids: readonly string[]): Promise<void> {
  const { tabs, tabOf } = getOrganising();
  const out = Object.entries(tabOf).filter(([p, t]) => t === id && !ids.includes(p));
  return save({
    tabs: tabs.map((t) => (t.id === id ? { ...t, name: name.trim() } : t)),
    tabOf: Object.fromEntries([...out.map(([p]) => [p, null]), ...ids.map((p) => [p, id])]),
  });
}

/** Moves a tab one place to the left or the right. */
export function shiftTab(id: string, by: -1 | 1): void {
  const tabs = [...getOrganising().tabs];
  const at = tabs.findIndex((t) => t.id === id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= tabs.length) return;
  [tabs[at], tabs[to]] = [tabs[to]!, tabs[at]!];
  void save({ tabs });
}

/** Deletes a tab. Its projects stay, in no tab. Returns what puts it all back. */
export function deleteTab(id: string): () => void {
  const before = getOrganising();
  const members = Object.keys(before.tabOf).filter((p) => before.tabOf[p] === id);
  void save({ tabs: before.tabs.filter((t) => t.id !== id), tabOf: Object.fromEntries(members.map((p) => [p, null])) }, { tab: null });
  return () => {
    const now = getOrganising().tabs;
    const tab = before.tabs.find((t) => t.id === id)!;
    const tabs = [...now];
    tabs.splice(before.tabs.indexOf(tab), 0, tab);
    void save({ tabs, tabOf: Object.fromEntries(members.map((p) => [p, id])) }, { tab: id });
  };
}

/** Drops what was remembered about a project that is removed from the app. */
export function forgetProject(id: string): void {
  const o = getOrganising();
  if (o.tabOf[id] || o.pinned[id] || o.archived[id]) void save({ tabOf: { [id]: null }, pinned: { [id]: null }, archived: { [id]: null } });
}

/** The project used last, passing over archived ones unless there is no other. */
export function lastUsedProject(projects: readonly Project[], archived: Organising["archived"]): Project | undefined {
  const byUse = [...projects].sort((a, b) => b.last_opened_at - a.last_opened_at);
  return byUse.find((p) => !archived[p.id]) ?? byUse[0];
}

/** The same, asked outside a component. */
export const getLastUsedProject = () => lastUsedProject(useProjectsStore.getState().projects, getOrganising().archived);
