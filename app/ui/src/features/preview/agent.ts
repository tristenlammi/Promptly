import { showRightTab } from "@/app/layout";
import { navigate, parseHash } from "@/app/router";
import { toast } from "@/components/ui";
import { call } from "@/lib/engine";
import type { PreviewCommand, PreviewCommandEvent } from "@/protocol";
import { getShell, type PpBrowser } from "@/lib/shell";
import { useThreadsStore } from "@/stores/threads";
import { keepBehind, usePreviewBus } from "./bus";
import { isPreviewable } from "./url";

/** Threads whose agent opened something while the person was elsewhere: shown when they come. */
const toShow = new Set<string>();

/** Whether a thread's agent opened something for the person to see, asked once. */
export function takeToShow(threadId: string): boolean {
  return toShow.delete(threadId);
}

/**
 * An agent asked for something in a thread's preview (it was given tools for that). With the
 * thread on screen, the preview panel is shown and does it, in the page the person is looking
 * at. With another one on screen it is done out of sight (`BehindPreviews`), so the agent is
 * never held up by where the person is; what it opened is shown when they come to the thread.
 */
export function onPreviewCommand(e: PreviewCommandEvent): void {
  if (e.browser) return void onBrowserCommand(e);
  const route = parseHash(window.location.hash);
  if (route.name === "thread" && route.threadId === e.thread_id) showRightTab("preview", { toggle: false });
  else {
    keepBehind(e.thread_id);
    if (e.command.op === "open" && isPreviewable(e.command.url) && !toShow.has(e.thread_id)) {
      toShow.add(e.thread_id);
      const title = useThreadsStore.getState().byId[e.thread_id]?.title;
      toast(title ? `“${title}” opened a preview` : "A preview was opened", {
        action: { label: "Show", onClick: () => navigate({ name: "thread", threadId: e.thread_id }) },
      });
    }
  }
  usePreviewBus.setState((s) => ({ agent: [...s.agent, e].slice(-20) }));
}

/**
 * An agent asked for something in the app's browser window. Only the desktop app has one, and
 * it does not matter which thread is on screen: a helper working in the background may browse
 * too. A window in an ordinary browser says nothing, and the engine tells the agent so.
 */
async function onBrowserCommand(e: PreviewCommandEvent): Promise<void> {
  const browser = getShell()?.browser;
  if (!browser) return;
  try {
    answerPreview(e.request_id, true, await browse(browser, e.command));
  } catch (err) {
    // The shell rejects with a sentence for the agent.
    answerPreview(e.request_id, false, typeof err === "string" ? err : err instanceof Error ? err.message : "The browser could not do that.");
  }
}

function browse(browser: PpBrowser, c: PreviewCommand): Promise<string> {
  switch (c.op) {
    case "open":
      return browser.open(c.url);
    case "click":
      return browser.drive("click", { target: c.target });
    case "type":
      return browser.drive("type", { target: c.target, text: c.text, submit: c.submit });
    case "screenshot":
      return browser.drive("screenshot", c.target ? { target: c.target } : {});
    case "console":
      return Promise.reject("The browser has no console tool.");
    default:
      return browser.drive(c.op);
  }
}

export function answerPreview(requestId: string, ok: boolean, text: string): void {
  // Nothing more can be done if the engine is gone: the agent is told by the engine's own wait.
  void call("preview.answer", { request_id: requestId, ok, text }).catch(() => {});
}

/** What the agent is doing, in a few words, for the line under the preview. */
export function describeCommand(c: PreviewCommand): string {
  switch (c.op) {
    case "open":
      return `opened ${c.url}`;
    case "snapshot":
      return "read the page";
    case "click":
      return `clicked ${/^\d+$/.test(c.target) ? `item ${c.target}` : c.target}`;
    case "type":
      return `typed into ${/^\d+$/.test(c.target) ? `item ${c.target}` : c.target}`;
    case "console":
      return "read the console";
    case "screenshot":
      return c.target ? "took a picture of part of the page" : "took a picture of the page";
    case "back":
      return "went back";
  }
}
