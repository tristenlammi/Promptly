import type { AnyCommand as Command } from "@/lib/commands";
import type { ActionDef } from "@/lib/keys";
import type { Project, Thread } from "@/protocol";
import { scoreFields } from "./match";
import type { Mode } from "./modes";

/** One line of the list. The palette draws it and knows what Enter does for its kind. */
export type Row =
  | { kind: "command"; key: string; command: Command }
  | { kind: "thread"; key: string; thread: Thread; projectName: string }
  | { kind: "project"; key: string; project: Project }
  | { kind: "newThread"; key: string; project: Project }
  | { kind: "file"; key: string; path: string; name: string; line?: number }
  | { kind: "shortcut"; key: string; action: ActionDef; chord: string | null }
  | { kind: "link"; key: string; title: string }
  /** The answer typed for a command that asked for one. */
  | { kind: "answer"; key: string; text: string }
  /** What was typed, as the first message of a new thread. */
  | { kind: "ask"; key: string; text: string };

export interface Section {
  id: string;
  heading: string;
  rows: Row[];
  /** How many matches were left out by the cap. */
  more?: number;
}

/**
 * What the list shows at most. The palette does not virtualise: it caps, and says how many
 * more there are so the person narrows the search. Scoring is over everything.
 */
export const LIMITS = {
  /** Per kind when searching everything. */
  mixedCommands: 8,
  mixedThreads: 8,
  mixedProjects: 4,
  mixedNewThread: 3,
  /** In a single-kind mode (`>`, `@`, `#`). */
  single: 100,
  /** With nothing typed. */
  emptyRecentCommands: 5,
  emptyThreads: 5,
  emptyCommands: 10,
} as const;

export interface BuildInput {
  mode: Mode;
  text: string;
  commands: Command[];
  /** Recently used command ids, newest first. */
  recents: string[];
  threads: Thread[];
  projects: Project[];
  /** Archived projects: found by a search for them, not offered otherwise. */
  archived?: Record<string, unknown>;
  /** Every action with the chord it answers to now. */
  actions: { action: ActionDef; chord: string | null }[];
}

const current = (input: BuildInput) => input.projects.filter((p) => !input.archived?.[p.id]);

interface Scored<T> {
  item: T;
  score: number;
}

function top<T>(list: Scored<T>[], n: number): { items: T[]; more: number } {
  list.sort((a, b) => b.score - a.score);
  return { items: list.slice(0, n).map((s) => s.item), more: Math.max(0, list.length - n) };
}

function recencyBonus(id: string, recents: string[]): number {
  const i = recents.indexOf(id);
  return i < 0 ? 0 : 20 * (1 - i / recents.length);
}

function commandRow(command: Command): Row {
  return { kind: "command", key: `cmd:${command.id}`, command };
}

function scoreCommands(text: string, commands: Command[], recents: string[]): Scored<Command>[] {
  const out: Scored<Command>[] = [];
  for (const c of commands) {
    const s = scoreFields(text, [
      { text: c.title, weight: 1 },
      { text: (c.keywords ?? []).join(" "), weight: 0.6 },
      { text: c.group ?? "", weight: 0.4 },
      { text: c.id.replace(/[._-]/g, " "), weight: 0.3 },
    ]);
    if (s !== null) out.push({ item: c, score: s + recencyBonus(c.id, recents) });
  }
  return out;
}

function threadRows(text: string, threads: Thread[], projectName: (id: string) => string, n: number): { rows: Row[]; more: number } {
  const row = (t: Thread): Row => ({ kind: "thread", key: `thread:${t.id}`, thread: t, projectName: projectName(t.project_id) });
  if (!text) {
    return { rows: threads.slice(0, n).map(row), more: Math.max(0, threads.length - n) };
  }
  const scored: Scored<Thread>[] = [];
  for (const t of threads) {
    const s = scoreFields(text, [
      { text: t.title, weight: 1 },
      { text: projectName(t.project_id), weight: 0.5 },
    ]);
    if (s !== null) scored.push({ item: t, score: s });
  }
  const { items, more } = top(scored, n);
  return { rows: items.map(row), more };
}

function projectRows(text: string, projects: Project[], n: number): { rows: Row[]; more: number } {
  const row = (p: Project): Row => ({ kind: "project", key: `project:${p.id}`, project: p });
  if (!text) {
    const sorted = [...projects].sort((a, b) => b.last_opened_at - a.last_opened_at);
    return { rows: sorted.slice(0, n).map(row), more: Math.max(0, sorted.length - n) };
  }
  const scored: Scored<Project>[] = [];
  for (const p of projects) {
    const s = scoreFields(text, [
      { text: p.name, weight: 1 },
      { text: p.path, weight: 0.3 },
    ]);
    if (s !== null) scored.push({ item: p, score: s });
  }
  const { items, more } = top(scored, n);
  return { rows: items.map(row), more };
}

function newThreadRows(text: string, projects: Project[], n: number): Row[] {
  const scored: Scored<Project>[] = [];
  for (const p of projects) {
    const s = scoreFields(text, [{ text: `New thread in ${p.name}`, weight: 1 }]);
    if (s !== null) scored.push({ item: p, score: s });
  }
  return top(scored, n).items.map((project) => ({ kind: "newThread", key: `new:${project.id}`, project }));
}

function section(id: string, heading: string, rows: Row[], more = 0): Section[] {
  return rows.length ? [{ id, heading, rows, ...(more ? { more } : {}) }] : [];
}

function commandSections(input: BuildInput, includeNew: boolean): Section[] {
  const { text, commands, recents } = input;
  const projects = current(input);
  if (text) {
    const scored = scoreCommands(text, commands, recents);
    const newRows = includeNew ? newThreadRows(text, projects, LIMITS.mixedNewThread) : [];
    const { items, more } = top(scored, LIMITS.single);
    return section("commands", "Commands", [...items.map(commandRow), ...newRows], more);
  }
  const byId = new Map(commands.map((c) => [c.id, c]));
  const recent = recents.map((id) => byId.get(id)).filter((c): c is Command => !!c);
  const recentIds = new Set(recent.map((c) => c.id));
  const groups = new Map<string, Command[]>();
  for (const c of commands) {
    if (recentIds.has(c.id)) continue;
    const g = c.group ?? "Commands";
    groups.set(g, [...(groups.get(g) ?? []), c]);
  }
  const out: Section[] = section("recent", "Recently used", recent.map(commandRow));
  for (const [g, cs] of groups) out.push({ id: `group:${g}`, heading: g, rows: cs.map(commandRow) });
  if (includeNew) out.push(...section("new-thread", "New thread", newThreadRows("", projects, LIMITS.single)));
  return out;
}

function shortcutSections(input: BuildInput): Section[] {
  const rows = new Map<string, Row[]>();
  const sorted = [...input.actions].sort((a, b) => a.action.title.localeCompare(b.action.title));
  for (const { action, chord } of sorted) {
    if (input.text) {
      const s = scoreFields(input.text, [
        { text: action.title, weight: 1 },
        { text: chord ?? "", weight: 0.5 },
        { text: action.id.replace(/[._-]/g, " "), weight: 0.3 },
        { text: action.group ?? "", weight: 0.4 },
      ]);
      if (s === null) continue;
    }
    const g = action.group ?? "Other";
    rows.set(g, [...(rows.get(g) ?? []), { kind: "shortcut", key: `action:${action.id}`, action, chord }]);
  }
  return [...rows].map(([g, rs]) => ({ id: `shortcuts:${g}`, heading: g, rows: rs }));
}

/** Everything the list shows for a mode (the files mode is filled in by the palette itself). */
export function buildSections(input: BuildInput, projectName: (id: string) => string): Section[] {
  const { mode, text } = input;
  switch (mode) {
    case "commands":
      return commandSections(input, true);
    case "threads": {
      const { rows, more } = threadRows(text, input.threads, projectName, LIMITS.single);
      return section("threads", "Threads", rows, more);
    }
    case "projects": {
      const { rows, more } = projectRows(text, text ? input.projects : current(input), LIMITS.single);
      return section("projects", "Projects", rows, more);
    }
    case "shortcuts":
      return shortcutSections(input);
    case "files":
      return [];
    case "all": {
      if (!text) {
        const byId = new Map(input.commands.map((c) => [c.id, c]));
        const recent = input.recents
          .map((id) => byId.get(id))
          .filter((c): c is Command => !!c)
          .slice(0, LIMITS.emptyRecentCommands);
        const recentIds = new Set(recent.map((c) => c.id));
        const rest = input.commands.filter((c) => !recentIds.has(c.id)).slice(0, LIMITS.emptyCommands);
        const t = threadRows("", input.threads, projectName, LIMITS.emptyThreads);
        return [
          ...section("recent", "Recently used", recent.map(commandRow)),
          ...section("threads", "Recent threads", t.rows),
          ...section("commands", "Commands", rest.map(commandRow)),
        ];
      }
      // A project already has its own "Go to <project>" command; show it once.
      const commands = input.commands.filter((c) => !c.id.startsWith("goto.project."));
      const c = top(scoreCommands(text, commands, input.recents), LIMITS.mixedCommands);
      const t = threadRows(text, input.threads, projectName, LIMITS.mixedThreads);
      const p = projectRows(text, input.projects, LIMITS.mixedProjects);
      return [
        ...section("commands", "Commands", c.items.map(commandRow), c.more),
        ...section("new-thread", "New thread", newThreadRows(text, current(input), LIMITS.mixedNewThread)),
        ...section("threads", "Threads", t.rows, t.more),
        ...section("projects", "Projects", p.rows, p.more),
      ];
    }
  }
}
