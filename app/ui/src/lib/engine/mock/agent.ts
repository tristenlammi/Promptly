import type { Answer, ApprovalDecision, InputPart, Item, Turn, TurnsStartResult, Usage } from "@/protocol";
import { takeCheckpoint } from "./checkpoints";
import { HOUR, newId, now } from "./ids";
import { inputText, runScript } from "./script";
import type { MockContext, ThreadRecord } from "./state";
import { TurnFailed, TurnIO } from "./turnio";

/**
 * Runs scripted turns for every thread: one at a time per thread, the rest queued; honours
 * interrupt, approvals and answers. A turn that was seeded as running (no script behind it)
 * is finished by {@link Agent.settleOrphan} once the person has answered everything it asks.
 */
export class Agent {
  private limitUse = 31;

  constructor(private readonly ctx: MockContext) {}

  /**
   * Starts a turn now, or queues it behind the one running (or behind messages already
   * waiting), as the engine does. With `steer` while a turn runs, a provider that can take a
   * message mid-turn gets it in that turn; the scripted `fake` provider cannot, so it waits.
   */
  start(rec: ThreadRecord, parts: InputPart[], steer = false): TurnsStartResult {
    const turnId = newId("turn");
    const open = this.openTurn(rec);
    if (rec.running || open) {
      if (steer && open && this.canSteer(rec)) {
        const t = now();
        const item: Item = {
          id: newId("item"),
          thread_id: rec.thread.id,
          turn_id: open.id,
          seq: rec.nextSeq++,
          status: "completed",
          created_at: t,
          completed_at: t,
          parent_id: null,
          kind: { type: "user_message", parts },
        };
        rec.items.push(item);
        this.ctx.emit("thread.item", { thread_id: rec.thread.id, item });
        return { turn_id: open.id, queued: false, steered: true };
      }
      return this.enqueue(rec, turnId, parts);
    }
    if (rec.queued.some((q) => !q.held)) return this.enqueue(rec, turnId, parts);
    void this.run(rec, turnId, parts);
    return { turn_id: turnId, queued: false, steered: false };
  }

  /** Takes back a waiting or held message. False when there is no such message. */
  cancelQueued(rec: ThreadRecord, turnId: string): boolean {
    const i = rec.queued.findIndex((q) => q.turn_id === turnId);
    if (i < 0) return false;
    rec.queued.splice(i, 1);
    this.emitQueued(rec);
    return true;
  }

  /** Moves a waiting message to the front (a held one is let go). False when unknown. */
  queueFirst(rec: ThreadRecord, turnId: string): boolean {
    const q = rec.queued.find((x) => x.turn_id === turnId);
    if (!q) return false;
    rec.queued = [{ ...q, held: false }, ...rec.queued.filter((x) => x !== q)];
    this.emitQueued(rec);
    return true;
  }

  /** Sends a held message: it waits behind the others, or starts now. Null when unknown. */
  sendQueued(rec: ThreadRecord, turnId: string): TurnsStartResult | null {
    const q = rec.queued.find((x) => x.turn_id === turnId);
    if (!q) return null;
    if (!q.held) return { turn_id: turnId, queued: true, steered: false };
    rec.queued = [...rec.queued.filter((x) => x !== q), { ...q, held: false, created_at: now() }];
    const busy = !!rec.running || !!this.openTurn(rec);
    const waiting = rec.queued.filter((x) => !x.held).length;
    this.emitQueued(rec);
    if (!busy) this.next(rec);
    return { turn_id: turnId, queued: busy || waiting > 1, steered: false };
  }

  private enqueue(rec: ThreadRecord, turnId: string, parts: InputPart[]): TurnsStartResult {
    rec.queued.push({ turn_id: turnId, thread_id: rec.thread.id, input: parts, created_at: now(), held: false });
    this.emitQueued(rec);
    return { turn_id: turnId, queued: true, steered: false };
  }

  private emitQueued(rec: ThreadRecord): void {
    this.ctx.emit("thread.queued", { thread_id: rec.thread.id, queued: rec.queued });
  }

  /** Whether the thread's agent takes a message into a running turn (the scripted `fake` one does not). */
  private canSteer(rec: ThreadRecord): boolean {
    return rec.thread.provider_id !== "fake";
  }

  /** Stops the running turn. Queued messages stay queued and the next one starts. */
  interrupt(rec: ThreadRecord): void {
    if (rec.running) {
      rec.running.abort(new DOMException("Interrupted", "AbortError"));
      return;
    }
    const turn = this.openTurn(rec);
    if (!turn) return;
    this.cancelOpenItems(rec, turn.id);
    this.endTurn(rec, turn, "interrupted");
    this.next(rec);
  }

  /** Answers an approval. False when there is no such open request. */
  decide(rec: ThreadRecord, requestId: string, decision: ApprovalDecision): boolean {
    const waiting = rec.pendingApprovals.get(requestId);
    if (waiting) {
      waiting(decision);
      return true;
    }
    const item = this.openRequest(rec, requestId, "approval");
    if (!item || item.kind.type !== "approval") return false;
    item.kind.decision = decision;
    if (decision.type === "approve_for_thread" || decision.type === "approve_for_team") rec.approveAll = true;
    this.settleItem(rec, item, decision.type === "deny" ? "cancelled" : "completed");
    return true;
  }

  answer(rec: ThreadRecord, requestId: string, answers: Answer[]): boolean {
    const waiting = rec.pendingQuestions.get(requestId);
    if (waiting) {
      waiting(answers);
      return true;
    }
    const item = this.openRequest(rec, requestId, "question");
    if (!item || item.kind.type !== "question") return false;
    // One that stays open after its turn may be put aside, and is not asked about any more.
    const aside = answers.length === 0;
    item.kind.answers = aside ? null : answers;
    this.settleItem(rec, item, aside ? "cancelled" : "completed");
    if (requestId.startsWith("ask:") && !rec.items.some((i) => i.kind.type === "question" && i.status === "in_progress")) {
      rec.thread.waits_for = null;
      this.ctx.emit("thread.updated", rec.thread);
    }
    return true;
  }

  private async run(rec: ThreadRecord, turnId: string, parts: InputPart[]): Promise<void> {
    const controller = new AbortController();
    rec.running = controller;
    const turnNumber = rec.turns.length + 1;
    const turn: Turn = {
      id: turnId,
      thread_id: rec.thread.id,
      status: "running",
      started_at: now(),
      completed_at: null,
      checkpoint_before: takeCheckpoint(rec, turnId, "before", `Before turn ${turnNumber}`),
      checkpoint_after: null,
      usage: null,
      error: null,
    };
    rec.turns.push(turn);
    rec.thread.status = "running";
    const io = new TurnIO(this.ctx, rec, turnId, controller.signal);
    io.emitThread();
    this.ctx.emit("thread.turn", { thread_id: rec.thread.id, turn });
    io.done({ type: "user_message", parts });

    let status: Turn["status"] = "completed";
    try {
      await io.sleep(250);
      await runScript(io, parts, turnNumber);
    } catch (e) {
      if (controller.signal.aborted) status = "interrupted";
      else {
        status = "failed";
        turn.error = e instanceof TurnFailed ? e.message : "The agent stopped unexpectedly.";
      }
    }
    rec.running = null;
    if (status === "interrupted") this.cancelOpenItems(rec, turnId);
    turn.checkpoint_after = takeCheckpoint(rec, turnId, "after", `After turn ${turnNumber}`);
    turn.usage = this.usage(rec);
    rec.thread.preview = preview(rec) ?? inputText(parts).slice(0, 120);
    this.endTurn(rec, turn, status);
    this.next(rec);
  }

  private endTurn(rec: ThreadRecord, turn: Turn, status: Turn["status"]): void {
    turn.status = status;
    turn.completed_at = now();
    this.ctx.emit("thread.turn", { thread_id: rec.thread.id, turn });
    rec.thread.status = status === "failed" ? "failed" : "idle";
    rec.thread.unread = true;
    if (turn.usage) rec.thread.usage = turn.usage;
    rec.thread.updated_at = now();
    this.ctx.emit("thread.updated", rec.thread);
    if (rec.thread.provider_id === "claude") {
      this.limitUse = Math.min(99, this.limitUse + 3);
      this.ctx.emit("providers.limits", {
        provider_id: "claude",
        windows: [
          { label: "5 hours", used_percent: this.limitUse, resets_at: now() + 3 * HOUR, minutes: 300, models: [] },
          { label: "week", used_percent: Math.round(this.limitUse / 3), resets_at: now() + 4 * 24 * HOUR, minutes: 10080, models: [] },
          { label: "week (Fable)", used_percent: Math.round(this.limitUse / 2), resets_at: now() + 4 * 24 * HOUR, minutes: 10080, group: "Fable", models: ["Fable"] },
        ],
      });
    }
  }

  /** Starts the next waiting message, if nothing runs. Held messages are left alone. */
  private next(rec: ThreadRecord): void {
    if (rec.running || this.openTurn(rec)) return;
    const q = rec.queued.find((x) => !x.held);
    if (!q) return;
    rec.queued = rec.queued.filter((x) => x !== q);
    this.emitQueued(rec);
    void this.run(rec, q.turn_id, q.input);
  }

  /** The last turn, if it is still running without a script (seeded that way). */
  private openTurn(rec: ThreadRecord): Turn | null {
    const last = rec.turns.at(-1);
    return last && last.status === "running" ? last : null;
  }

  private openRequest(rec: ThreadRecord, requestId: string, type: "approval" | "question"): Item | undefined {
    return rec.items.find((i) => i.kind.type === type && "request_id" in i.kind && i.kind.request_id === requestId && i.status === "in_progress");
  }

  private settleItem(rec: ThreadRecord, item: Item, status: Item["status"]): void {
    item.status = status;
    item.completed_at = now();
    this.ctx.emit("thread.item", { thread_id: rec.thread.id, item });
    void this.settleOrphan(rec, item.turn_id);
  }

  /** A seeded running turn whose requests are all answered: the agent carries on and ends it. */
  private async settleOrphan(rec: ThreadRecord, turnId: string): Promise<void> {
    if (rec.running) return;
    const turn = rec.turns.find((t) => t.id === turnId);
    if (!turn || turn.status !== "running") return;
    const stillOpen = rec.items.some((i) => i.turn_id === turnId && i.status === "in_progress" && (i.kind.type === "approval" || i.kind.type === "question"));
    if (stillOpen) return;
    const controller = new AbortController();
    rec.running = controller;
    rec.thread.status = "running";
    const io = new TurnIO(this.ctx, rec, turnId, controller.signal);
    io.emitThread();
    let status: Turn["status"] = "completed";
    try {
      await io.sleep(300);
      await io.say("Thanks, that's everything I needed. Carrying on with what you approved and skipping the rest.");
    } catch {
      status = "interrupted";
      this.cancelOpenItems(rec, turnId);
    }
    rec.running = null;
    turn.usage = this.usage(rec);
    rec.thread.preview = preview(rec);
    this.endTurn(rec, turn, status);
    this.next(rec);
  }

  private cancelOpenItems(rec: ThreadRecord, turnId: string): void {
    for (const item of rec.items) {
      if (item.turn_id !== turnId || item.status !== "in_progress") continue;
      item.status = "cancelled";
      item.completed_at = now();
      this.ctx.emit("thread.item", { thread_id: rec.thread.id, item });
    }
    rec.pendingApprovals.clear();
    rec.pendingQuestions.clear();
  }

  private usage(rec: ThreadRecord): Usage {
    const prev = rec.thread.usage;
    const used = Math.min(195_000, (prev?.context_used ?? 8_000) + 4_000 + Math.round(Math.random() * 6_000));
    return {
      input_tokens: Math.round(used * 0.7),
      output_tokens: Math.round(used * 0.06),
      cached_input_tokens: Math.round(used * 0.5),
      context_used: used,
      context_window: prev?.context_window ?? 200_000,
      cost_usd: Math.round(((prev?.cost_usd ?? 0) + 0.04 + Math.random() * 0.08) * 100) / 100,
    };
  }
}

function preview(rec: ThreadRecord): string | null {
  for (let i = rec.items.length - 1; i >= 0; i--) {
    const k = rec.items[i]?.kind;
    if (k?.type === "assistant_message" && k.text) return k.text.replace(/\s+/g, " ").slice(0, 120);
  }
  return null;
}
