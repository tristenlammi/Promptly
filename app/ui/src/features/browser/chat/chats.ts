import { create } from "zustand";
import { toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { BROWSER_PROJECT, isBrowserChat } from "@/lib/browserChat";
import type { PpWebState } from "@/lib/shell";
import type { ModelInfo, ProviderInfo, Thread } from "@/protocol";
import { isProviderReady, loadThreads, updateUiSettings, upsertThread, useProvidersStore, useThreadsStore } from "@/stores";
import { useSettingsStore } from "@/stores/settings";
import { setLook, shown, useWebStore, web } from "../store";
import { wrote } from "./asks";
import { pageBlock, type SharedPage } from "./page";

/** Where the model that new chats start with is remembered (`Settings.ui`). */
const DEFAULT = "browserChat";

export interface Choice {
  provider: string;
  model: string | null;
}

/** Only an agent that takes the app's tools can use the tabs. */
export const canBrowse = (p: ProviderInfo) => p.capabilities.agent_preview;

/** The middle size of Claude: the newest one, which is the first that its program names. */
const middle = (models: ModelInfo[]) => {
  const all = models.filter((m) => /sonnet/i.test(`${m.id} ${m.name}`));
  return all.find((m) => !/\[1m\]|1m context/i.test(`${m.id} ${m.name}`)) ?? all[0];
};

/** What a new chat starts with: what the person made the default, or Claude's middle model. */
export function defaultChoice(providers: ProviderInfo[], kept: Partial<Choice> | null | undefined): Choice | null {
  const fit = providers.filter(canBrowse);
  const own = fit.find((p) => p.id === kept?.provider);
  if (own && (!kept?.model || own.models.some((m) => m.id === kept.model))) return { provider: own.id, model: kept?.model ?? null };
  const p = fit.find((x) => x.id === "claude" && isProviderReady(x)) ?? fit.find((x) => x.id !== "fake" && isProviderReady(x)) ?? fit.find(isProviderReady);
  if (!p) return null;
  return { provider: p.id, model: (middle(p.models) ?? p.models.find((m) => m.is_default))?.id ?? null };
}

export const keptChoice = () => (useSettingsStore.getState().settings?.ui as Record<string, unknown> | undefined)?.[DEFAULT] as Partial<Choice> | undefined;
export const makeDefault = (c: Choice) => updateUiSettings({ [DEFAULT]: { ...c } });
export const DEFAULT_SETTING = DEFAULT;

interface ChatStore {
  /** The chat that stands ready where none has been started: a thread without a message yet. */
  spare: string | null;
  starting: boolean;
  /** Pages the person took off a message, by address: they are not sent along. */
  off: Record<string, true>;
}
export const useChatStore = create<ChatStore>(() => ({ spare: null, starting: false, off: {} }));

/** The chat of the tab in front, if its place has one. */
export const chatHere = (s: PpWebState | null): string | null => s?.tabs.find((t) => t.id === s.active)?.place ?? null;
/** The chats that have tabs, in any of the profiles. */
export const everyPlace = (s: PpWebState | null): string[] => s?.placed ?? s?.tabs.map((t) => t.place).filter((p): p is string => !!p) ?? [];
export const groupHere = (s: PpWebState | null) => s?.groups.find((g) => g.id === s.tabs.find((t) => t.id === s.active)?.group);

const unused = (t: Thread) => isBrowserChat(t) && !t.preview && t.status === "idle" && t.title === "New thread" && !t.archived;

/** Has a chat ready to write in. Nothing is started for every tab that is looked at. */
export async function readySpare(want?: Choice): Promise<string | null> {
  const s = useChatStore.getState();
  if (s.starting) return s.spare;
  const { providers, elsewhere } = useProvidersStore.getState();
  const choice = want ?? defaultChoice([...providers, ...elsewhere], keptChoice());
  if (!choice) return null;
  useChatStore.setState({ starting: true });
  try {
    if (!useThreadsStore.getState().lists[`p:${BROWSER_PROJECT}`]) await loadThreads(BROWSER_PROJECT);
    const placed = new Set(everyPlace(useWebStore.getState().state));
    const all = Object.values(useThreadsStore.getState().byId).filter((t) => unused(t) && !placed.has(t.id));
    let t = all.find((x) => x.provider_id === choice.provider);
    if (t && t.model !== choice.model && choice.model) {
      t = await call("threads.update", { thread_id: t.id, model: choice.model });
      upsertThread(t);
    }
    t ??= await call("browser.chat", { provider_id: choice.provider, model: choice.model });
    upsertThread(t);
    useChatStore.setState({ spare: t.id });
    for (const old of all) if (old.id !== t.id) void call("threads.delete", { thread_id: old.id, remove_worktree: false, force: false }).catch(() => {});
    return t.id;
  } catch (e) {
    toast.error("Couldn't start a chat", { description: errorMessage(e) });
    return null;
  } finally {
    useChatStore.setState({ starting: false });
  }
}

/** Leaves the chat of this place in the list of earlier ones and starts with an empty one. */
export async function newChat(choice?: Choice) {
  if (chatHere(useWebStore.getState().state)) await web("chat", { chat: "" });
  await readySpare(choice);
}

/** Goes on with an earlier chat: where its tabs are, or here. */
export async function goOn(thread: Thread) {
  const state = useWebStore.getState().state;
  const at = state?.tabs.find((t) => t.place === thread.id);
  if (at) await web("select", { id: at.id });
  else await web("chat", { chat: thread.id });
  setLook({ chat: true });
}

/** From a notification: shows the browser with this chat. */
export async function openChat(id: string) {
  // To the profile it is of.
  await web("show", { chat: id });
  const thread = useThreadsStore.getState().byId[id];
  if (thread) await goOn(thread);
}

/** Is the person looking at this chat now? */
export function watching(id: string): boolean {
  const { state, look } = useWebStore.getState();
  return document.hasFocus() && !!state?.showing && look.chat && chatHere(state) === id;
}

const soon = <T,>(p: Promise<T>, ms: number): Promise<T | null> => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);

/** The pages a message would be sent with: those in sight that the person did not take off. */
export function pagesHere(state: PpWebState | null, off: Record<string, true>) {
  if (!state || state.panel === "vault") return [];
  return shown(state).tabs.filter((t) => /^https?:/.test(t.url) && !off[t.url]);
}

/** Before a message goes: the chat gets its place at these tabs, and the message the page. */
export async function withPage(threadId: string): Promise<string | null> {
  wrote(threadId);
  if (chatHere(useWebStore.getState().state) !== threadId) await web("chat", { chat: threadId });
  if (useChatStore.getState().spare === threadId) useChatStore.setState({ spare: null });
  const state = useWebStore.getState().state;
  const tabs = pagesHere(state, useChatStore.getState().off);
  const shell = window.__PP_SHELL__;
  if (!tabs.length || !shell?.web) return null;
  const pages = await Promise.all(
    tabs.map(async (tab) => {
      if (tab.private) return { tab, page: null };
      const asked = shell.web!("agent", { chat: threadId, call: { tool: "share", args: { tab: tab.id } } }).catch(() => null);
      return { tab, page: (await soon(asked, 7000)) as SharedPage | null };
    }),
  );
  return pageBlock(threadId, pages, state?.active ?? null);
}

/** Ties the group of the tab in front to a project; a tab in no group gets one for it. */
export async function tie(project: { id: string; name: string }, group?: number) {
  try {
    const main = await call("projects.main", { project_id: project.id });
    upsertThread(main);
    const into = group ?? groupHere(useWebStore.getState().state)?.id ?? ((await web("group", {})) as number | undefined);
    if (into) await web("tie", { group: into, project: project.id, chat: main.id, text: project.name });
  } catch (e) {
    toast.error("Couldn't tie it to the project", { description: errorMessage(e) });
  }
}

/** Brings a project's tabs to the front, or begins some for it. */
export async function openProjectTabs(project: { id: string; name: string }, tab?: number) {
  try {
    const main = await call("projects.main", { project_id: project.id });
    upsertThread(main);
    await web("show");
    await web("project", { project: project.id, chat: main.id, text: project.name });
    if (tab) await web("select", { id: tab });
  } catch (e) {
    toast.error("Couldn't open its tabs", { description: errorMessage(e) });
  }
}

let told = "";
/** Tells the engine which threads have tabs, whenever that changes: a project has the tools for
 *  them only then. */
export function tellPlaced(state: PpWebState | null, again = false) {
  if (!state) return;
  const ids = [...new Set(everyPlace(state))].sort();
  const text = ids.join();
  if (text === told && !again) return;
  told = text;
  void call("browser.placed", { thread_ids: ids }).catch(() => (told = ""));
}
