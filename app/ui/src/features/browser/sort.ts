import type { PpBookmark } from "@/lib/shell";

/** Finds a bookmark or folder, the folder it is in and its place there. */
export function findMark(list: PpBookmark[], id: string, parent: PpBookmark | null = null): { mark: PpBookmark; parent: PpBookmark | null; at: number } | null {
  for (const [at, mark] of list.entries()) {
    if (mark.id === id) return { mark, parent, at };
    const inner = mark.children && findMark(mark.children, id, mark);
    if (inner) return inner;
  }
  return null;
}

/** Is `id` this folder, or somewhere in it? */
export const holds = (mark: PpBookmark, id: string): boolean => mark.id === id || !!mark.children?.some((c) => holds(c, id));

/** `at` counts the others in the folder. The browser counts what is moved as well. */
export function placeOf(children: PpBookmark[], id: string | null, at: number): number {
  const others = children.filter((c) => c.id !== id);
  return at >= others.length ? children.length : children.indexOf(others[at]!);
}

const change = (list: PpBookmark[], parent: string, f: (children: PpBookmark[]) => PpBookmark[]): PpBookmark[] =>
  list.map((m) => (m.children ? { ...m, children: m.id === parent ? f(m.children) : change(m.children, parent, f) } : m));

const without = (list: PpBookmark[], id: string): PpBookmark[] => list.filter((m) => m.id !== id).map((m) => (m.children ? { ...m, children: without(m.children, id) } : m));

/** The bookmarks once `mark` is the `at`th of the others in `parent`. */
export function putMark(list: PpBookmark[], mark: PpBookmark, parent: string, at: number): PpBookmark[] {
  return change(without(list, mark.id), parent, (c) => [...c.slice(0, at), mark, ...c.slice(at)]);
}

/** What a place in a row or column means for what is held over it. */
export function spot(along: number, start: number, end: number, folder: boolean, joins: boolean): "before" | "into" | "after" {
  const f = (along - start) / Math.max(1, end - start);
  const edge = folder ? 0.24 : 0.34;
  if (joins && f > edge && f < 1 - edge) return "into";
  return f < 0.5 ? "before" : "after";
}
