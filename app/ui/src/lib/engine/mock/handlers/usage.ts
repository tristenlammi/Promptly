import type { KnownLimits } from "@/protocol";
import { DAY, now } from "../ids";
import type { HandlerContext, HandlerGroup } from "./common";

/**
 * What the app knows of each subscription. The mock remembers the limits its agent last said
 * (it listens to its own `providers.limits`) and counts the turns started in the last day.
 */
export function usageHandlers(ctx: HandlerContext): HandlerGroup<"providers.usage"> {
  const known = new Map<string, KnownLimits>();
  const emit = ctx.emit;
  ctx.emit = (event, data) => {
    if (event === "providers.limits") {
      const limits = data as KnownLimits["limits"];
      known.set(limits.provider_id, { limits, seen_at: now() });
    }
    emit(event, data);
  };

  return {
    "providers.usage": () => {
      const since = now() - DAY;
      const turns = new Map<string, number>();
      for (const rec of ctx.state.threads.values()) {
        const n = rec.turns.filter((t) => t.started_at >= since).length;
        if (n > 0) turns.set(rec.thread.provider_id, (turns.get(rec.thread.provider_id) ?? 0) + n);
      }
      return {
        limits: [...known.values()],
        turns_last_day: [...turns].map(([provider_id, n]) => ({ provider_id, turns: n })),
      };
    },
  };
}
