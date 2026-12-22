import { newId, now } from "./ids";
import type { CheckpointRecord, ThreadRecord } from "./state";

/** At most this many saved points per thread; the oldest go first. */
const MAX_CHECKPOINTS = 200;

/** Saves the thread's workspace as it is now. */
export function takeCheckpoint(rec: ThreadRecord, turnId: string | null, phase: CheckpointRecord["phase"], label: string): string {
  const id = newId("cp");
  rec.checkpoints.push({
    checkpoint: { id, thread_id: rec.thread.id, turn_id: turnId, label, created_at: now() },
    files: rec.workspace.snapshot(),
    phase,
  });
  if (rec.checkpoints.length > MAX_CHECKPOINTS) rec.checkpoints.splice(0, rec.checkpoints.length - MAX_CHECKPOINTS);
  return id;
}
