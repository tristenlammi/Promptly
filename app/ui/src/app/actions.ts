import { create } from "zustand";
import { toast } from "@/components/ui/Toast";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Thread, ThreadsCreateParams } from "@/protocol";
import { getLastUsedProject } from "@/stores/organising";
import { useProjectsStore } from "@/stores/projects";
import { useThreadDetailStore } from "@/stores/threadDetail";
import { upsertThread, useThreadsStore } from "@/stores/threads";
import { navigate, parseHash } from "./router";

/** The project a "new thread" goes to: the one in view, else the most recently opened. */
export function currentProjectForNewThread(): string | null {
  const r = parseHash(window.location.hash);
  if (r.name === "project" || r.name === "project-setup") return r.projectId;
  if (r.name === "thread") {
    const t = useThreadDetailStore.getState().details[r.threadId]?.data?.thread;
    if (t) return t.project_id;
  }
  return getLastUsedProject()?.id ?? null;
}

/** What the person chose when told a project already has a Main chat. */
export type SecondChatAnswer = "create" | "open-main" | "cancel";

/** The question on screen, if any: "This project already has a main chat". */
export interface SecondChatAsk {
  projectId: string;
  projectName: string;
  mainId: string;
  answer: (a: SecondChatAnswer) => void;
}

/** Drawn by `SecondChatDialog` (mounted once, with the app's other dialogs). */
export const useSecondChatStore = create<{ ask: SecondChatAsk | null }>(() => ({ ask: null }));

/**
 * The project's Main chat as far as this page knows: set on the project, loaded, and not
 * archived. Undefined when the project names one that is not loaded here (ask the engine).
 */
function knownMain(projectId: string): Thread | null | undefined {
  const project = useProjectsStore.getState().projects.find((p) => p.id === projectId);
  // Read with care: a project from an older engine has no `setup`.
  const mainId = (project as { setup?: { main_thread?: string | null } } | undefined)?.setup?.main_thread;
  if (!mainId) return null;
  const main = useThreadsStore.getState().byId[mainId];
  if (!main) return useThreadsStore.getState().lists["all:archived"]?.status === "ready" ? null : undefined;
  return main.archived ? null : main;
}

/** True when {@link confirmSecondChat} would answer "create" at once, without asking. */
export function secondChatNeedsNoAsking(projectId: string): boolean {
  return knownMain(projectId) === null;
}

/**
 * Every "new thread" the person asks for goes through here before a thread is made. A project
 * with a Main chat is meant to be worked through that chat, so a second top-level chat is only
 * made after a warning: "create" to go on, "open-main" (already navigated there) or "cancel".
 * Threads the engine makes itself (helpers, `projects.main`) do not come this way.
 */
export async function confirmSecondChat(projectId: string): Promise<SecondChatAnswer> {
  let main = knownMain(projectId);
  if (main === undefined) {
    // Named by the project but not loaded here: see whether it still exists.
    const mainId = useProjectsStore.getState().projects.find((p) => p.id === projectId)?.setup.main_thread;
    try {
      const got = mainId ? (await call("threads.get", { thread_id: mainId })).thread : null;
      main = got && !got.archived ? got : null;
    } catch {
      main = null;
    }
  }
  if (!main) return "create";
  const mainId = main.id;
  const projectName = useProjectsStore.getState().projects.find((p) => p.id === projectId)?.name ?? "this project";
  // One question at a time: a newer one cancels the one before it.
  useSecondChatStore.getState().ask?.answer("cancel");
  return new Promise<SecondChatAnswer>((resolve) => {
    let done = false;
    const answer = (a: SecondChatAnswer) => {
      if (done) return;
      done = true;
      useSecondChatStore.setState({ ask: null });
      if (a === "open-main") navigate({ name: "thread", threadId: mainId });
      resolve(a);
    };
    useSecondChatStore.setState({ ask: { projectId, projectName, mainId, answer } });
  });
}

/**
 * Makes a thread (with the project's and settings' defaults unless given) and opens it.
 * Asks first when the project already has a Main chat (see {@link confirmSecondChat}).
 */
export async function createThreadAndOpen(
  projectId: string | null = currentProjectForNewThread(),
  params: Omit<ThreadsCreateParams, "project_id"> = {},
): Promise<string | null> {
  if (!projectId) {
    toast("Add a project first", { description: "Threads live in a project folder." });
    return null;
  }
  if ((await confirmSecondChat(projectId)) !== "create") return null;
  try {
    const thread = await call("threads.create", { project_id: projectId, ...params });
    upsertThread(thread);
    navigate({ name: "thread", threadId: thread.id });
    return thread.id;
  } catch (e) {
    toast.error("Couldn't start a thread", { description: errorMessage(e) });
    return null;
  }
}
