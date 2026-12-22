import type { InputPart } from "@/protocol";
import { newId, now } from "../ids";
import { inputText } from "../script";
import { fail, threadRecord, type HandlerContext, type HandlerGroup } from "./common";

type TurnMethods =
  | "turns.start"
  | "turns.interrupt"
  | "turns.approve"
  | "turns.answer"
  | "turns.attach"
  | "turns.read_attachment"
  | "turns.cancel_queued"
  | "turns.send_queued"
  | "turns.queue_first";

/** The largest file `turns.attach` keeps, like the engine. */
const MAX_ATTACHMENT = 20 * 1024 * 1024;
/** What a thread is called until its first message names it (the engine's `DEFAULT_TITLE`). */
const DEFAULT_TITLE = "New thread";

/** The engine's mime guess: from the extension. */
function mimeOf(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const known: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", svg: "image/svg+xml" };
  return known[ext] ?? "application/octet-stream";
}

const notWaiting = () => fail("conflict", "That message isn't waiting any more: it has started, or was taken back.");
const nothingOpen = () => fail("conflict", "That question isn't waiting for an answer any more.");

/** The engine's `clip`: at most `max` characters, an ellipsis when cut. */
function clip(text: string, max: number): string {
  const t = text.trim();
  const chars = [...t];
  if (chars.length <= max) return t;
  return chars.slice(0, max).join("").trimEnd() + "…";
}

/** The engine's `title_from`: the first line with words, about 60 characters. */
function titleFrom(parts: InputPart[]): string | null {
  const line = inputText(parts)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return line ? clip(line, 60) : null;
}

export function turnHandlers(ctx: HandlerContext): HandlerGroup<TurnMethods> {
  return {
    "turns.start": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      if (p.input.length === 0 || p.input.every((x) => x.type === "text" && !x.text.trim())) fail("invalid", "The message is empty.");
      const provider = ctx.state.providers.find((x) => x.id === rec.thread.provider_id);
      if (!provider || !provider.installed) fail("provider_unavailable", `${provider?.name ?? "This agent"} is not installed on this computer.`);
      if (provider.auth.status === "signed_out") fail("provider_unavailable", `You are not signed in to ${provider.name}. Sign in, then send again.`);
      const t = rec.thread;
      const title = t.title === DEFAULT_TITLE ? titleFrom(p.input) : null;
      const changed =
        (p.model != null && p.model !== t.model) ||
        (p.effort != null && p.effort !== t.effort) ||
        (p.mode != null && p.mode !== t.mode) ||
        title != null ||
        t.archived;
      if (p.model != null) t.model = p.model;
      if (p.effort != null) t.effort = p.effort;
      if (p.mode != null) t.mode = p.mode;
      if (title) t.title = title;
      t.archived = false;
      if (changed) {
        rec.thread.updated_at = now();
        ctx.emit("thread.updated", rec.thread);
      }
      return ctx.agent.start(rec, p.input, p.steer ?? false);
    },
    "turns.interrupt": (p) => {
      ctx.agent.interrupt(threadRecord(ctx, p.thread_id));
      return {};
    },
    "turns.approve": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      if (!ctx.agent.decide(rec, p.request_id, p.decision)) nothingOpen();
      return {};
    },
    "turns.answer": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      if (!ctx.agent.answer(rec, p.request_id, p.answers)) nothingOpen();
      return {};
    },
    "turns.attach": (p) => {
      threadRecord(ctx, p.thread_id);
      if (p.data_base64.length > (MAX_ATTACHMENT / 3) * 4 + 8) fail("invalid", "That file is larger than 20 MB.");
      const safe = p.name.split(/[\\/]/).pop()?.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "") || "file";
      const path = `${ctx.state.dataDir}/attachments/${p.thread_id}/${newId("a").slice(-12)}-${safe}`;
      const kept = ctx.state.attachments.get(p.thread_id) ?? new Map<string, string>();
      kept.set(path, p.data_base64);
      ctx.state.attachments.set(p.thread_id, kept);
      return { path };
    },
    "turns.read_attachment": (p) => {
      threadRecord(ctx, p.thread_id);
      const data = ctx.state.attachments.get(p.thread_id)?.get(p.path);
      if (data === undefined) fail("not_found", "That picture isn't kept with this conversation any more.");
      return { data_base64: data, mime: mimeOf(p.path) };
    },
    "turns.cancel_queued": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      if (!ctx.agent.cancelQueued(rec, p.turn_id)) notWaiting();
      return {};
    },
    "turns.queue_first": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      if (!ctx.agent.queueFirst(rec, p.turn_id)) notWaiting();
      return {};
    },
    "turns.send_queued": (p) => {
      const rec = threadRecord(ctx, p.thread_id);
      return ctx.agent.sendQueued(rec, p.turn_id) ?? notWaiting();
    },
  };
}
