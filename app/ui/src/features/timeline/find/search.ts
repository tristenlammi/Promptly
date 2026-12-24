import type { Item } from "@/protocol";
import type { Row } from "../model/rows";

/**
 * Find within a thread: which rows hold the words looked for. Pure, and over the thread's own
 * data, not what happens to be drawn: the list is virtualised, so most of a long thread is
 * not on the page to be searched there.
 */

/** A row that holds the words. */
export interface Hit {
  /** Its place in the list of rows searched, folded ones included. */
  rowIndex: number;
  rowKey: string;
  /** The items in that row (and inside it, for a helper agent) that hold the words. */
  itemIds: string[];
}

/** Everything of an item a person could read in the thread, as one string. */
export function itemText(item: Pick<Item, "kind">): string {
  const k = item.kind;
  switch (k.type) {
    case "user_message":
      return k.parts.map((p) => (p.type === "text" ? p.text : p.type === "mention" ? `@${p.path}` : p.type === "file" ? p.name : "")).join(" ");
    case "assistant_message":
    case "reasoning":
      return k.text;
    case "command":
      return `${k.command}\n${k.output}`;
    case "file_change":
      return k.changes.map((c) => `${c.path}\n${c.patch ?? ""}`).join("\n");
    case "file_read":
      return k.paths.join("\n");
    case "search":
      return [k.query, k.path, k.summary].filter(Boolean).join("\n");
    case "web":
      return Object.values(k)
        .filter((v): v is string => typeof v === "string")
        .join("\n");
    case "tool":
      return [k.name, k.server, k.title, k.output].filter(Boolean).join("\n");
    case "todos":
      return k.entries.map((e) => e.text).join("\n");
    case "plan":
      return k.markdown;
    case "sub_agent":
      return [k.name, k.prompt, k.summary].filter(Boolean).join("\n");
    case "approval": {
      const r = k.request;
      if (r.type === "command") return [r.command, r.reason].filter(Boolean).join("\n");
      if (r.type === "file_change") return r.changes.map((c) => c.path).join("\n");
      if (r.type === "tool") return [r.name, r.reason].filter(Boolean).join("\n");
      return "";
    }
    case "question":
      return k.questions.map((q) => [q.header, q.text, ...q.options.map((o) => o.label)].filter(Boolean).join("\n")).join("\n");
    case "error":
      return k.message;
    case "notice":
      return k.text;
    case "team_plan":
      return [k.note, ...k.steps.flatMap((s) => [s.title, s.helper, s.detail]), k.state.state === "changes_asked" ? k.state.text : null].filter(Boolean).join("\n");
    case "job_done":
      return [k.summary, ...k.steps.flatMap((s) => [s.title, s.helper]), ...k.not_tried].filter(Boolean).join("\n");
    case "variants":
      return [k.brief, ...k.options.flatMap((o) => [o.helper, o.direction, o.note]), k.state.state === "mix_asked" ? k.state.text : null].filter(Boolean).join("\n");
    case "goal":
      return k.state === "set" || k.state === "cleared" || k.state === "met" ? k.condition : "";
    default:
      return "";
  }
}

/** Lower case, for a search that does not mind capitals. */
export function fold(s: string): string {
  return s.toLowerCase();
}

export interface FindInput {
  rows: readonly Row[];
  /** Every item id in order, children of helper agents included. */
  itemIds: readonly string[];
  items: Readonly<Record<string, Item | undefined>>;
  query: string;
}

/** The rows that hold `query`, top to bottom. Nothing for a blank query. */
export function findHits({ rows, itemIds, items, query }: FindInput): Hit[] {
  const q = fold(query.trim());
  if (!q) return [];

  // The row an item is drawn in: its own, its explore group's, or its helper agent's.
  const rowOf = new Map<string, number>();
  rows.forEach((row, i) => {
    if (row.type === "item") rowOf.set(row.itemId, i);
    else if (row.type === "explore") for (const id of row.itemIds) rowOf.set(id, i);
  });
  const rowFor = (id: string): number | undefined => {
    let cur: string | null | undefined = id;
    for (let depth = 0; cur && depth < 32; depth++) {
      const at = rowOf.get(cur);
      if (at !== undefined) return at;
      cur = items[cur]?.parent_id;
    }
    return undefined;
  };

  const byRow = new Map<number, string[]>();
  for (const id of itemIds) {
    const it = items[id];
    if (!it || !fold(itemText(it)).includes(q)) continue;
    const at = rowFor(id);
    if (at === undefined) continue;
    const list = byRow.get(at);
    if (list) list.push(id);
    else byRow.set(at, [id]);
  }
  return [...byRow.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([rowIndex, ids]) => ({ rowIndex, rowKey: rows[rowIndex]!.key, itemIds: ids }));
}

/**
 * What has to be open for the words in a hit to be on the page: each item that holds them,
 * every helper agent it is inside, the explore group of a read or search, the diff of a
 * changed file, and the work line the row sits behind.
 */
export function keysToOpen(
  hit: Hit,
  query: string,
  rows: readonly Row[],
  items: Readonly<Record<string, Item | undefined>>,
  keyOf: { explore: (first: string) => string; file: (itemId: string, path: string) => string },
): string[] {
  const q = fold(query.trim());
  const keys = new Set<string>();
  for (const id of hit.itemIds) {
    // A changed file's diff is folded on its own: open the ones that hold the words.
    const k = items[id]?.kind;
    if (k?.type === "file_change") {
      for (const c of k.changes) if (fold(c.patch ?? "").includes(q)) keys.add(keyOf.file(id, c.path));
    }
    let cur: string | null | undefined = id;
    for (let depth = 0; cur && depth < 32; depth++) {
      keys.add(cur);
      cur = items[cur]?.parent_id;
    }
  }
  const row = rows[hit.rowIndex];
  if (row?.type === "explore" && row.itemIds[0]) keys.add(keyOf.explore(row.itemIds[0]));
  if (row?.fold) keys.add(row.fold);
  return [...keys];
}
