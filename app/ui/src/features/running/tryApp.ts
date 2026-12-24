import { showRightTab } from "@/app/layout";
import { toast } from "@/components/ui";
import { requestOpen } from "@/features/preview/bus";
import { runInTerminal } from "@/features/terminal/commands";
import { call } from "@/lib/engine";
import { openExternal } from "@/lib/openExternal";

/** A first start may build the whole app: the engine waits up to five minutes for it. */
const START_CALL = { timeoutMs: 330_000 } as const;

/**
 * Starts a project's app for the person, from a chat's own folder when one is given, and puts
 * it in front of them: a page in the preview, a tool in a terminal. A program with a window of
 * its own has opened that.
 */
export async function tryApp(projectId: string, threadId: string | null): Promise<void> {
  const { url, terminal } = await call("running.start", { project_id: projectId, restart: false, thread_id: threadId }, START_CALL);
  if (url) {
    if (threadId) {
      requestOpen(threadId, url);
      showRightTab("preview", { toggle: false });
    } else openExternal(url);
  } else if (terminal) {
    await runInTerminal({ command: terminal, title: "App", workspace: threadId ? { kind: "thread", thread_id: threadId } : { kind: "project", project_id: projectId } });
  } else toast.success("The app is running", { description: "It has a window of its own." });
}
