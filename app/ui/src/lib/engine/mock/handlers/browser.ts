import { BROWSER_PROJECT } from "@/lib/browserChat";
import { fail, type HandlerContext, type HandlerGroup } from "./common";
import { threadHandlers } from "./threads";

type BrowserMethods = "browser.chat" | "browser.placed";

export function browserHandlers(ctx: HandlerContext): HandlerGroup<BrowserMethods> {
  const threads = threadHandlers(ctx);
  return {
    "browser.chat": async (p) => {
      // The mock keeps no hidden project: the chat borrows the folder of the first one.
      const project = ctx.state.projects[0] ?? fail("not_found", "There is no project.");
      const t = await threads["threads.create"]({ project_id: project.id, provider_id: p.provider_id, model: p.model, effort: p.effort, mode: "build", access: "supervised", workspace: { kind: "local" } });
      const rec = ctx.state.threads.get(t.id)!;
      rec.thread.project_id = BROWSER_PROJECT;
      ctx.emit("thread.updated", rec.thread);
      return rec.thread;
    },
    "browser.placed": () => ({}),
  };
}
