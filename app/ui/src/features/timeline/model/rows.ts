import type { Item } from "@/protocol";

/**
 * The timeline as a flat list of rows, the unit the virtualiser measures and positions.
 *
 * Built only from what never changes about an item once it exists (its id, turn, parent and
 * kind type), so the list is rebuilt only when items or turns are added, never while text
 * streams into one of them.
 */
/** `fold`: the key of the work line it sits behind, when it does (see `work.ts`). */
export type Row = { fold?: string } & (
  | {
      type: "item";
      key: string;
      turnId: string;
      itemId: string;
      /** The first row of its turn (the person's message, usually). */
      first: boolean;
      /** A to-do list that a later one in the same turn replaced. */
      superseded: boolean;
    }
  | {
      /** Several reads and searches in a row, shown as one "Explored" line. */
      type: "explore";
      key: string;
      turnId: string;
      itemIds: string[];
      first: boolean;
    }
  | {
      /** The line the steps of a turn fold behind. */
      type: "work";
      key: string;
      turnId: string;
      /** What is behind it, in order (the items inside a helper agent left out). */
      itemIds: string[];
      first: boolean;
      /** The turn goes on and this is its latest stretch: more steps may still come. */
      live: boolean;
    }
  | {
      /** The quiet line under a turn: time, status, usage, changes, rewind. */
      type: "footer";
      key: string;
      turnId: string;
      /** Every `file_change` item of the turn, sub-agents' included. */
      fileChangeIds: string[];
      /** The turn's latest item (sub-agents' included): what the working line describes. */
      lastItemId: string | null;
    }
);

/** The least of an item the row builder looks at. */
export type ItemShape = Pick<Item, "id" | "turn_id" | "parent_id"> & { kind: Pick<Item["kind"], "type"> };

export interface RowInput {
  rootIds: readonly string[];
  /** Every item id in seq order, sub-agent children included. */
  itemIds: readonly string[];
  items: Readonly<Record<string, ItemShape | undefined>>;
  /** Turn ids by start time. */
  turnIds: readonly string[];
}

/** Kinds that fold into an "Explored" group when two or more come one after another. */
export const EXPLORE_KINDS: ReadonlySet<string> = new Set(["file_read", "search"]);

/** Fewest consecutive reads/searches that make a group. */
export const EXPLORE_MIN = 2;

export function exploreKey(firstItemId: string): string {
  return `explore:${firstItemId}`;
}

export function buildRows({ rootIds, itemIds, items, turnIds }: RowInput): Row[] {
  // What each turn holds, from every item (children too): file changes, the latest item.
  const fileChanges = new Map<string, string[]>();
  const lastItem = new Map<string, string>();
  for (const id of itemIds) {
    const it = items[id];
    if (!it) continue;
    lastItem.set(it.turn_id, id);
    if (it.kind.type === "file_change") {
      const list = fileChanges.get(it.turn_id);
      if (list) list.push(id);
      else fileChanges.set(it.turn_id, [id]);
    }
  }

  // The last root index of each turn: its footer goes right after it.
  const lastRootIndex = new Map<string, number>();
  const lastTodos = new Map<string, string>();
  rootIds.forEach((id, i) => {
    const it = items[id];
    if (!it) return;
    lastRootIndex.set(it.turn_id, i);
    if (it.kind.type === "todos") lastTodos.set(it.turn_id, id);
  });

  const footer = (turnId: string): Row => ({
    type: "footer",
    key: `footer:${turnId}`,
    turnId,
    fileChangeIds: fileChanges.get(turnId) ?? [],
    lastItemId: lastItem.get(turnId) ?? null,
  });

  const rows: Row[] = [];
  const seenTurns = new Set<string>();
  let i = 0;
  while (i < rootIds.length) {
    const id = rootIds[i]!;
    const it = items[id];
    if (!it) {
      i++;
      continue;
    }
    const turnId = it.turn_id;
    const first = !seenTurns.has(turnId);
    seenTurns.add(turnId);

    // A run of reads/searches in the same turn.
    let j = i;
    if (EXPLORE_KINDS.has(it.kind.type)) {
      while (j + 1 < rootIds.length) {
        const next = items[rootIds[j + 1]!];
        if (!next || next.turn_id !== turnId || !EXPLORE_KINDS.has(next.kind.type)) break;
        j++;
      }
    }
    if (j - i + 1 >= EXPLORE_MIN) {
      const ids = rootIds.slice(i, j + 1) as string[];
      rows.push({ type: "explore", key: exploreKey(id), turnId, itemIds: ids, first });
    } else {
      j = i;
      rows.push({
        type: "item",
        key: `item:${id}`,
        turnId,
        itemId: id,
        first,
        superseded: it.kind.type === "todos" && lastTodos.get(turnId) !== id,
      });
    }
    if (lastRootIndex.get(turnId) === j) rows.push(footer(turnId));
    i = j + 1;
  }

  // Turns with nothing shown yet (one that has just started).
  for (const t of turnIds) if (!seenTurns.has(t)) rows.push(footer(t));
  return rows;
}

/**
 * Keeps row objects that did not change identical to the previous build's, so a memoised row
 * does not re-render when a new item is appended somewhere else.
 */
export function reuseRows(prev: readonly Row[], next: Row[]): Row[] {
  if (!prev.length) return next;
  const byKey = new Map(prev.map((r) => [r.key, r]));
  return next.map((r) => {
    const old = byKey.get(r.key);
    return old && sameRow(old, r) ? old : r;
  });
}

function sameRow(a: Row, b: Row): boolean {
  if (a.type !== b.type || a.turnId !== b.turnId || a.fold !== b.fold) return false;
  if (a.type === "item" && b.type === "item") return a.itemId === b.itemId && a.first === b.first && a.superseded === b.superseded;
  if (a.type === "explore" && b.type === "explore") return a.first === b.first && sameList(a.itemIds, b.itemIds);
  if (a.type === "work" && b.type === "work") return a.first === b.first && a.live === b.live && sameList(a.itemIds, b.itemIds);
  if (a.type === "footer" && b.type === "footer") return a.lastItemId === b.lastItemId && sameList(a.fileChangeIds, b.fileChangeIds);
  return false;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** A first guess at a row's height before it is measured, in pixels. */
export function estimateRowSize(row: Row, kind: string | undefined): number {
  if (row.type === "footer") return 36;
  if (row.type === "explore") return 32;
  const top = row.first ? 24 : 0;
  if (row.type === "work") return top + 32;
  switch (kind) {
    case "user_message":
      return top + 56;
    case "assistant_message":
      return top + 96;
    case "todos":
      return top + 140;
    case "approval":
    case "question":
    case "plan":
      return top + 160;
    case "team_plan":
      return top + 40;
    case "job_done":
      return top + 180;
    case "variants":
      return top + 460;
    case "sub_agent":
      return top + 64;
    default:
      return top + 32;
  }
}
