import type { Item, ItemKind, ItemStatus, Turn, TurnStatus, Usage } from "@/protocol";

/** Builds a seeded timeline: turns and items with increasing `seq` and times. */
export class TimelineBuilder {
  readonly turns: Turn[] = [];
  readonly items: Item[] = [];
  private seq = 0;
  private time: number;
  private turn: Turn | null = null;
  private turnCount = 0;

  constructor(
    readonly threadId: string,
    startAt: number,
  ) {
    this.time = startAt;
  }

  /** Starts a turn; returns its id. */
  begin(checkpoints?: { before: string; after?: string }): string {
    this.turnCount += 1;
    const id = `${this.threadId}-turn${this.turnCount}`;
    this.turn = {
      id,
      thread_id: this.threadId,
      status: "running",
      started_at: this.tick(5_000),
      completed_at: null,
      checkpoint_before: checkpoints?.before ?? null,
      checkpoint_after: checkpoints?.after ?? null,
      usage: null,
      error: null,
    };
    this.turns.push(this.turn);
    return id;
  }

  /** Ends the current turn. */
  end(status: TurnStatus, usage?: Usage, error?: string): void {
    if (!this.turn) return;
    this.turn.status = status;
    this.turn.completed_at = this.tick(2_000);
    this.turn.usage = usage ?? null;
    this.turn.error = error ?? null;
    this.turn = null;
  }

  add(kind: ItemKind, opts: { status?: ItemStatus; parentId?: string; id?: string } = {}): Item {
    if (!this.turn) throw new Error("TimelineBuilder.add outside a turn");
    this.seq += 1;
    const status = opts.status ?? "completed";
    const created = this.tick(3_000);
    const item: Item = {
      id: opts.id ?? `${this.threadId}-i${this.seq}`,
      thread_id: this.threadId,
      turn_id: this.turn.id,
      seq: this.seq,
      status,
      created_at: created,
      completed_at: status === "in_progress" ? null : created + 800,
      parent_id: opts.parentId ?? null,
      kind,
    };
    this.items.push(item);
    return item;
  }

  user(text: string): Item {
    return this.add({ type: "user_message", parts: [{ type: "text", text }] });
  }

  say(text: string): Item {
    return this.add({ type: "assistant_message", text });
  }

  think(text: string): Item {
    return this.add({ type: "reasoning", text });
  }

  get nextSeq(): number {
    return this.seq + 1;
  }

  get lastTime(): number {
    return this.time;
  }

  private tick(ms: number): number {
    this.time += ms;
    return this.time;
  }
}

export function usage(contextUsed: number, cost: number): Usage {
  return {
    input_tokens: Math.round(contextUsed * 0.7),
    output_tokens: Math.round(contextUsed * 0.08),
    cached_input_tokens: Math.round(contextUsed * 0.5),
    context_used: contextUsed,
    context_window: 200_000,
    cost_usd: cost,
  };
}
