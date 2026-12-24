import type { CheckpointRef, Item } from "@/protocol";
import { newId, now } from "../ids";
import { takeCheckpoint } from "../checkpoints";
import { workspaceChanged } from "../notify";
import { diffMaps } from "../patch";
import type { ThreadRecord } from "../state";
import { isIgnored, type FileMap } from "../workspace";
import { checkPath, fail, threadRecord, type HandlerContext, type HandlerGroup } from "./common";

type CheckpointMethods = "checkpoints.list" | "checkpoints.diff" | "checkpoints.restore" | "checkpoints.commits_since";

function filesAt(rec: ThreadRecord, ref: CheckpointRef): FileMap {
  if (ref.kind === "working") return rec.workspace.working;
  const cp = rec.checkpoints.find((c) => c.checkpoint.id === ref.id) ?? fail("not_found", "That saved point doesn't exist.");
  return cp.files;
}

export function checkpointHandlers(ctx: HandlerContext): HandlerGroup<CheckpointMethods> {
  return {
    "checkpoints.list": (p) => ({ checkpoints: threadRecord(ctx, p.thread_id).checkpoints.map((c) => c.checkpoint) }),
    "checkpoints.diff": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      return { files: diffMaps(filesAt(rec, p.from), filesAt(rec, p.to), { path: p.path ?? null, withPatch: !p.summary_only, skip: isIgnored }) };
    },
    "checkpoints.commits_since": () => ({ commits: 0, latest: null }),
    "checkpoints.restore": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      const cp = rec.checkpoints.find((c) => c.checkpoint.id === p.checkpoint_id) ?? fail("not_found", "That saved point doesn't exist.");
      // Busy anywhere in the same folder (this thread or another one working in it), like the engine.
      const busy =
        rec.running ||
        rec.turns.at(-1)?.status === "running" ||
        [...ctx.state.threads.values()].some((r) => r !== rec && r.workspace === rec.workspace && r.running);
      if (busy) fail("conflict", "A turn is running in this folder (in this thread or another thread of the project). Stop it before going back to a saved point.");
      // Which turns go, decided before anything is touched (as the engine does).
      let rewind: { index: number } | null = null;
      if (p.rewind_conversation && p.before_turn_id) {
        const index = rec.turns.findIndex((t) => t.id === p.before_turn_id);
        if (index < 0) fail("invalid", "That part of the conversation is gone already.");
        rewind = { index };
      } else if (p.rewind_conversation) {
        const turnId = cp.checkpoint.turn_id ?? fail("invalid", "That saved point doesn't belong to a turn, so the conversation can't be taken back to it.");
        const index = rec.turns.findIndex((t) => t.id === turnId);
        if (index < 0) fail("invalid", "That part of the conversation is gone already.");
        const turn = rec.turns[index]!;
        const keep = turn.checkpoint_after === cp.checkpoint.id && turn.checkpoint_before !== cp.checkpoint.id;
        rewind = { index: keep ? index + 1 : index };
      }
      const undo = takeCheckpoint(rec, null, "manual", "Before going back");
      const ws = rec.workspace;
      const paths = p.paths ? p.paths.map(checkPath) : [...new Set([...ws.working.keys(), ...cp.files.keys()])].filter((x) => !isIgnored(x));
      let restored = 0;
      for (const path of paths) {
        const want = cp.files.get(path);
        if (ws.working.get(path) === want) continue;
        ws.write(path, want);
        restored++;
      }
      if (rewind) rewindConversation(ctx, rec, rewind.index);
      workspaceChanged(ctx, ws, []);
      return { restored, not_restored: [], undo_checkpoint_id: undo };
    },
  };
}

/** What the engine adds where the conversation was cut. */
export const REWIND_NOTICE = "The conversation was taken back to an earlier point. The agent no longer remembers what came after it.";

/**
 * Keeps the first `keep` turns, adds the notice to the last one left (or to a turn of its
 * own), puts a failed thread back to idle and tells the UI to read the thread again
 * (`thread.reset`): the removed turns and items are spelled out by no other event.
 */
export function rewindConversation(ctx: HandlerContext, rec: ThreadRecord, keep: number): void {
  const dropped = new Set(rec.turns.slice(keep).map((t) => t.id));
  rec.turns = rec.turns.slice(0, keep);
  rec.items = rec.items.filter((i) => !dropped.has(i.turn_id));
  const t = now();
  let turn = rec.turns.at(-1);
  if (!turn) {
    turn = { id: newId("turn"), thread_id: rec.thread.id, status: "completed", started_at: t, completed_at: t, checkpoint_before: null, checkpoint_after: null, usage: null, error: null };
    rec.turns.push(turn);
    ctx.emit("thread.turn", { thread_id: rec.thread.id, turn });
  }
  const notice: Item = {
    id: newId("item"),
    thread_id: rec.thread.id,
    turn_id: turn.id,
    seq: rec.nextSeq++,
    status: "completed",
    created_at: t,
    completed_at: t,
    parent_id: null,
    kind: { type: "notice", text: REWIND_NOTICE },
  };
  rec.items.push(notice);
  ctx.emit("thread.item", { thread_id: rec.thread.id, item: notice });
  if (rec.thread.status === "failed") rec.thread.status = "idle";
  rec.thread.updated_at = t;
  ctx.emit("thread.updated", rec.thread);
  ctx.emit("thread.reset", { thread_id: rec.thread.id });
}