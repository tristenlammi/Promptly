import type { Answer, ApprovalDecision, ApprovalRequest, DeltaField, Helper, Item, ItemKind, ItemStatus, PlansMode, Question } from "@/protocol";
import { newId, now } from "./ids";
import { workspaceChanged } from "./notify";
import type { MockContext, ThreadRecord } from "./state";

/** Thrown inside a scripted turn to end it as failed, with a sentence. */
export class TurnFailed extends Error {}

/** The item helpers one scripted turn uses: start, stream into, finish, and wait on the person. */
export class TurnIO {
  constructor(
    private readonly ctx: MockContext,
    readonly rec: ThreadRecord,
    readonly turnId: string,
    readonly signal: AbortSignal,
  ) {}

  get instant(): boolean {
    return this.ctx.instant;
  }

  /** The helpers this thread's agent can hand work to: none for a side chat or a helper's own run. */
  get team(): Helper[] {
    const t = this.rec.thread;
    if (t.side_of || t.helper) return [];
    const all = this.ctx.state.settings.team ?? [];
    const mine = this.ctx.state.projects.find((p) => p.id === t.project_id)?.team ?? [];
    return [...all.filter((h) => !mine.some((m) => m.name === h.name)), ...mine];
  }

  /** Whether an orchestrator's plan starts by itself in this thread's project. */
  get plans(): PlansMode {
    return this.ctx.state.projects.find((p) => p.id === this.rec.thread.project_id)?.setup.plans ?? "hands_off";
  }

  sleep(ms: number): Promise<void> {
    return this.ctx.sleep(ms, this.signal);
  }

  emitItem(item: Item): void {
    this.ctx.emit("thread.item", { thread_id: this.rec.thread.id, item });
  }

  /** Files of the thread's workspace changed: tell the UI (files and git). */
  workspaceChanged(paths: string[]): void {
    workspaceChanged(this.ctx, this.rec.workspace, paths);
  }

  emitThread(): void {
    this.rec.thread.updated_at = now();
    this.ctx.emit("thread.updated", this.rec.thread);
  }

  /** Adds an item (in progress unless said otherwise) and sends it whole. */
  start(kind: ItemKind, status: ItemStatus = "in_progress", parentId?: string): Item {
    const t = now();
    const item: Item = {
      id: newId("item"),
      thread_id: this.rec.thread.id,
      turn_id: this.turnId,
      seq: this.rec.nextSeq++,
      status,
      created_at: t,
      completed_at: status === "in_progress" ? null : t,
      parent_id: parentId ?? null,
      kind,
    };
    this.rec.items.push(item);
    this.emitItem(item);
    return item;
  }

  finish(item: Item, status: ItemStatus = "completed"): void {
    item.status = status;
    item.completed_at = now();
    this.emitItem(item);
  }

  /** Adds an item that is already complete. */
  done(kind: ItemKind, status: ItemStatus = "completed", parentId?: string): Item {
    return this.start(kind, status, parentId);
  }

  /** Appends text to an in-progress item a few characters at a time, as deltas. */
  async stream(item: Item, field: DeltaField, text: string, opts: { perLine?: boolean } = {}): Promise<void> {
    const pieces = opts.perLine ? splitLines(text, this.instant ? 200 : 2) : splitChars(text, this.instant);
    for (const piece of pieces) {
      this.signal.throwIfAborted();
      append(item, field, piece);
      this.ctx.emit("thread.item_delta", { thread_id: this.rec.thread.id, item_id: item.id, field, text: piece });
      await this.sleep(opts.perLine ? 40 + Math.random() * 60 : 15 + Math.random() * 15);
    }
  }

  /** A streamed message from the agent. */
  async say(text: string, kind: "assistant_message" | "reasoning" = "assistant_message"): Promise<Item> {
    const item = this.start({ type: kind, text: "" });
    await this.stream(item, "text", text);
    this.finish(item);
    return item;
  }

  /** Asks for a yes: an approval item, the thread waits on the person. */
  async approval(request: ApprovalRequest): Promise<ApprovalDecision> {
    const requestId = newId("req");
    const item = this.start({ type: "approval", request_id: requestId, request, decision: null });
    const decision = await this.waitFor<ApprovalDecision>(this.rec.pendingApprovals, requestId);
    if (item.kind.type === "approval") item.kind.decision = decision;
    this.finish(item, decision.type === "deny" ? "cancelled" : "completed");
    return decision;
  }

  async question(questions: Question[]): Promise<Answer[]> {
    const requestId = newId("req");
    const item = this.start({ type: "question", request_id: requestId, questions, answers: null });
    const answers = await this.waitFor<Answer[]>(this.rec.pendingQuestions, requestId);
    if (item.kind.type === "question") item.kind.answers = answers;
    this.finish(item);
    return answers;
  }

  private async waitFor<T>(pending: Map<string, (v: T) => void>, requestId: string): Promise<T> {
    this.rec.thread.status = "needs_you";
    this.emitThread();
    const value = await new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        pending.delete(requestId);
        reject(this.signal.reason);
      };
      if (this.signal.aborted) return onAbort();
      this.signal.addEventListener("abort", onAbort, { once: true });
      pending.set(requestId, (v) => {
        this.signal.removeEventListener("abort", onAbort);
        pending.delete(requestId);
        resolve(v);
      });
    });
    this.rec.thread.status = "running";
    this.emitThread();
    return value;
  }
}

function append(item: Item, field: DeltaField, piece: string): void {
  const k = item.kind;
  if (field === "text") {
    if (k.type === "assistant_message" || k.type === "reasoning") k.text += piece;
    else if (k.type === "plan") k.markdown += piece;
  } else if (k.type === "command") k.output += piece;
  else if (k.type === "tool") k.output = (k.output ?? "") + piece;
}

function splitChars(text: string, instant: boolean): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    const n = instant ? 400 : 2 + Math.floor(Math.random() * 5);
    out.push(text.slice(i, i + n));
    i += n;
  }
  return out;
}

function splitLines(text: string, perChunk: number): string[] {
  const lines = text.split(/(?<=\n)/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += perChunk) out.push(lines.slice(i, i + perChunk).join(""));
  return out;
}
