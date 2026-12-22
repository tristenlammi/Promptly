import type { Item, QueuedMessage, Thread, ThreadItemDeltaEvent, ThreadsGetResult, Turn } from "@/protocol";

/**
 * A thread's content, shaped for drawing: items by id plus id lists in `seq` order, so one
 * item can change without a new list (and without re-rendering the others).
 *
 * Pure functions: each returns a new state that shares every part it did not change, or the
 * same state when nothing changed.
 */
export interface TimelineState {
  thread: Thread;
  turns: Record<string, Turn>;
  /** Turn ids by `started_at`. */
  turnIds: string[];
  items: Record<string, Item>;
  /** Every item id, in `seq` order. */
  itemIds: string[];
  /** Items with no `parent_id`, in `seq` order: what the timeline draws at the top level. */
  rootIds: string[];
  /** A sub-agent's item id to its children's ids, in `seq` order. */
  childIds: Record<string, string[]>;
  /** Messages waiting to start (held ones too), oldest first: `thread.queued` replaces it. */
  queued: QueuedMessage[];
}

const NO_QUEUED: QueuedMessage[] = [];

export function fromSnapshot(res: ThreadsGetResult): TimelineState {
  const items: Record<string, Item> = {};
  const sorted = [...res.items].sort((a, b) => a.seq - b.seq);
  const rootIds: string[] = [];
  const childIds: Record<string, string[]> = {};
  for (const it of sorted) {
    items[it.id] = it;
    if (it.parent_id) (childIds[it.parent_id] ??= []).push(it.id);
    else rootIds.push(it.id);
  }
  const turns: Record<string, Turn> = {};
  for (const t of res.turns) turns[t.id] = t;
  const turnIds = [...res.turns].sort((a, b) => a.started_at - b.started_at).map((t) => t.id);
  const queued = res.queued?.length ? res.queued : NO_QUEUED;
  return { thread: res.thread, turns, turnIds, items, itemIds: sorted.map((i) => i.id), rootIds, childIds, queued };
}

/** Puts `id` into `ids` (ordered by seq) without changing the order of the rest. */
function insertBySeq(ids: string[], id: string, seq: number, items: Record<string, Item>): string[] {
  if (ids.includes(id)) return ids;
  let i = ids.length;
  while (i > 0 && (items[ids[i - 1]!]?.seq ?? -1) > seq) i--;
  const out = ids.slice();
  out.splice(i, 0, id);
  return out;
}

/** An item started, changed or finished (sent whole). */
export function applyItem(state: TimelineState, item: Item): TimelineState {
  const prev = state.items[item.id];
  const items = { ...state.items, [item.id]: item };
  if (prev) {
    // Known item: replace it. Its place never changes (seq is fixed), but its parent might be
    // set late; handle that too.
    if (prev.parent_id === item.parent_id) return { ...state, items };
  }
  let { rootIds, childIds } = state;
  if (prev) {
    if (prev.parent_id) {
      childIds = { ...childIds, [prev.parent_id]: (childIds[prev.parent_id] ?? []).filter((x) => x !== item.id) };
    } else {
      rootIds = rootIds.filter((x) => x !== item.id);
    }
  }
  if (item.parent_id) {
    childIds = { ...childIds, [item.parent_id]: insertBySeq(childIds[item.parent_id] ?? [], item.id, item.seq, items) };
  } else {
    rootIds = insertBySeq(rootIds, item.id, item.seq, items);
  }
  const itemIds = insertBySeq(state.itemIds, item.id, item.seq, items);
  return { ...state, items, itemIds, rootIds, childIds };
}

/** Text appended to one field of an item in progress. Unknown items are ignored (the whole
 *  item will come with its next `thread.item`). */
export function applyDelta(state: TimelineState, ev: Pick<ThreadItemDeltaEvent, "item_id" | "field" | "text">): TimelineState {
  const item = state.items[ev.item_id];
  if (!item || !ev.text) return state;
  const next = appendToItem(item, ev.field, ev.text);
  if (next === item) return state;
  return { ...state, items: { ...state.items, [item.id]: next } };
}

export function appendToItem(item: Item, field: ThreadItemDeltaEvent["field"], text: string): Item {
  const k = item.kind;
  if (field === "text") {
    if (k.type === "assistant_message" || k.type === "reasoning") return { ...item, kind: { ...k, text: k.text + text } };
    if (k.type === "plan") return { ...item, kind: { ...k, markdown: k.markdown + text } };
    return item;
  }
  if (k.type === "command") return { ...item, kind: { ...k, output: k.output + text } };
  if (k.type === "tool") return { ...item, kind: { ...k, output: (k.output ?? "") + text } };
  return item;
}

export function applyTurn(state: TimelineState, turn: Turn): TimelineState {
  const known = turn.id in state.turns;
  const turns = { ...state.turns, [turn.id]: turn };
  if (known) return { ...state, turns };
  const turnIds = [...state.turnIds, turn.id].sort((a, b) => (turns[a]?.started_at ?? 0) - (turns[b]?.started_at ?? 0));
  return { ...state, turns, turnIds };
}

export function applyThread(state: TimelineState, thread: Thread): TimelineState {
  return { ...state, thread };
}

/** The whole list of waiting messages (`thread.queued`). */
export function applyQueued(state: TimelineState, queued: QueuedMessage[]): TimelineState {
  return { ...state, queued: queued.length ? queued : NO_QUEUED };
}