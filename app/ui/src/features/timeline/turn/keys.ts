import type { TimelineState } from "@/stores";
import { fileKey } from "../model/collapse";
import { EXPLORE_KINDS, exploreKey } from "../model/rows";

/**
 * Every collapse key of one turn: its items (sub-agents' too), each changed file, and the
 * explore groups it may have (one key per read or search: a group is keyed by its first).
 */
export function turnCollapseKeys(data: Pick<TimelineState, "itemIds" | "items">, turnId: string): string[] {
  const keys: string[] = [];
  for (const id of data.itemIds) {
    const it = data.items[id];
    if (!it || it.turn_id !== turnId) continue;
    keys.push(id);
    if (it.kind.type === "file_change") for (const c of it.kind.changes) keys.push(fileKey(id, c.path));
    if (EXPLORE_KINDS.has(it.kind.type)) keys.push(exploreKey(id));
  }
  return keys;
}
