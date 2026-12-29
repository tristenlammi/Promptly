import { BROWSER_PROJECT } from "@/lib/browserChat";
import type { Thread } from "@/protocol";
import { MINUTE } from "../ids";
import { TimelineBuilder } from "./builder";
import type { SeededTimeline } from "./showcase";

/** The chat beside the pretend browser's first web page. */
export const BROWSER_CHAT_ID = "t-browser";

/** With the pretend shell around it (`?mock&shell`). */
export const shelled = () => typeof location !== "undefined" && new URLSearchParams(location.search).has("shell");

export function seedBrowserChat(t: number, folder: string): { thread: Thread; timeline: SeededTimeline } {
  const b = new TimelineBuilder(BROWSER_CHAT_ID, t - 12 * MINUTE);
  b.begin();
  b.user("Is there a place for two tents near the river in January?");
  b.say("Yes. Places **14 to 19** are nearest to the river mouth, and 16 and 17 are next to each other.\n\n- Bookings for the summer open on **Friday at nine**\n- A place takes one tent, so you need two\n- Dogs may come, on a lead");
  b.end("completed");
  b.begin();
  b.user("How far is the walk to the water from there?");
  b.say("About three minutes. The path over the dunes starts behind place 18.");
  b.end("completed");
  const thread: Thread = {
    id: BROWSER_CHAT_ID,
    project_id: BROWSER_PROJECT,
    title: "Two tents by the river",
    status: "idle",
    provider_id: "claude",
    model: "claude-sonnet-4-5",
    effort: null,
    mode: "build",
    access: "supervised",
    workspace: { kind: "local", path: folder, branch: null, base_branch: null },
    created_at: t - 12 * MINUTE,
    updated_at: t - 10 * MINUTE,
    archived: false,
    unread: false,
    usage: null,
    preview: "About three minutes. The path over the dunes starts behind place 18.",
  };
  return { thread, timeline: { turns: b.turns, items: b.items, nextSeq: b.nextSeq, checkpoints: [], lastTime: b.lastTime } };
}
