import { create } from "zustand";
import type { LineRow } from "@/components/ui/diff/rows";

/**
 * Notes on lines of a diff, written for the agent. They live in memory for the session, per
 * thread, and leave as one message when the person sends them.
 */
export interface Note {
  id: string;
  path: string;
  /** The ids of the lines it is about (see `LineRow.id`), in order. */
  lineIds: string[];
  /** "line 12", "lines 12–15", "removed lines 3–4". */
  where: string;
  /** The lines quoted, each with its diff mark ("+", "-" or " "). */
  quoted: string[];
  /** The first line on the new side, for opening the file there. */
  line: number | null;
  text: string;
}

/** At most this many notes per thread; more is a review, not a note. */
export const MAX_NOTES = 100;

interface NotesStore {
  byThread: Record<string, Note[]>;
}

export const useNotesStore = create<NotesStore>(() => ({ byThread: {} }));

const NONE: Note[] = [];

export function useNotes(threadId: string): Note[] {
  return useNotesStore((s) => s.byThread[threadId] ?? NONE);
}

let seq = 0;

export function addNote(threadId: string, note: Omit<Note, "id">): string | null {
  const list = useNotesStore.getState().byThread[threadId] ?? [];
  if (list.length >= MAX_NOTES) return null;
  const id = `note-${++seq}`;
  useNotesStore.setState((s) => ({ byThread: { ...s.byThread, [threadId]: [...list, { ...note, id }] } }));
  return id;
}

export function updateNote(threadId: string, id: string, text: string): void {
  useNotesStore.setState((s) => ({
    byThread: { ...s.byThread, [threadId]: (s.byThread[threadId] ?? []).map((n) => (n.id === id ? { ...n, text } : n)) },
  }));
}

export function removeNote(threadId: string, id: string): void {
  useNotesStore.setState((s) => ({
    byThread: { ...s.byThread, [threadId]: (s.byThread[threadId] ?? []).filter((n) => n.id !== id) },
  }));
}

export function clearNotes(threadId: string): void {
  useNotesStore.setState((s) => ({ byThread: { ...s.byThread, [threadId]: [] } }));
}

/** Describes where selected lines are, and quotes them. */
export function describeLines(lines: LineRow[]): Pick<Note, "where" | "quoted" | "line" | "lineIds"> {
  const news = lines.filter((l) => l.kind !== "del" && l.newNo !== null).map((l) => l.newNo!);
  const olds = lines.filter((l) => l.kind === "del" && l.oldNo !== null).map((l) => l.oldNo!);
  const range = (ns: number[]) => {
    const a = Math.min(...ns);
    const b = Math.max(...ns);
    return a === b ? `line ${a}` : `lines ${a}–${b}`;
  };
  const where = news.length ? range(news) : olds.length ? `removed ${range(olds)}` : "";
  return {
    where,
    quoted: lines.map((l) => (l.kind === "add" ? "+" : l.kind === "del" ? "-" : " ") + l.text),
    line: news.length ? Math.min(...news) : null,
    lineIds: lines.map((l) => l.id),
  };
}

function fenceFor(lines: string[]): string {
  let longest = 0;
  for (const l of lines) for (const m of l.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  return "`".repeat(Math.max(3, longest + 1));
}

/**
 * The one message that carries every note to the agent: each with its file, its lines and the
 * lines themselves, then what the person wrote.
 */
export function composeNotesMessage(notes: Note[]): string {
  const head =
    notes.length === 1
      ? "I have a note on your changes. Please address it:"
      : `I have ${notes.length} notes on your changes. Please address each one:`;
  const parts = notes.map((n, i) => {
    const fence = fenceFor(n.quoted);
    const where = n.where ? `, ${n.where}` : "";
    return [`${i + 1}. \`${n.path}\`${where}`, `${fence}diff`, ...n.quoted, fence, n.text.trim()].join("\n");
  });
  return [head, ...parts].join("\n\n");
}
