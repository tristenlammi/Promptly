import { setKeybindingOverrides } from "@/lib/keys/registry";
import type { EngineClient } from "@/lib/engine/types";
import { useConnectionStore } from "./connection";
import { putGitStatus, reloadGitStatuses } from "./git";
import { issuesChanged, reloadIssues } from "./issues";
import { jobsChanged, reloadJobs } from "./jobs";
import { reloadPlugins, usePluginsStore } from "./plugins";
import { loadProjects, useProjectsStore } from "./projects";
import { forDisplay, loadProviders, useProvidersStore } from "./providers";
import { loadSettings, useSettingsStore, withUnsentUi } from "./settings";
import { applyTimelineEvents, dropThreadDetail, refetchThreadDetail, reloadThreadDetails, type TimelineEvent } from "./threadDetail";
import { reloadThreadLists, removeThread, upsertThread } from "./threads";

/**
 * Wires the engine's events into the stores, once, at boot. Timeline events (`thread.*`) are
 * applied in batches, once per animation frame, in the order they came; everything else at
 * once. When the connection comes back after being lost, everything loaded so far is fetched
 * again (the engine does not replay what was missed).
 */
export function startSync(engine: EngineClient): () => void {
  const offs: Array<() => void> = [];

  // ---- Timeline batching ----
  let queue: TimelineEvent[] = [];
  let scheduled = false;
  const flush = () => {
    scheduled = false;
    const batch = queue;
    queue = [];
    applyTimelineEvents(batch);
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    if (typeof requestAnimationFrame === "function" && typeof document !== "undefined" && !document.hidden) {
      requestAnimationFrame(flush);
    } else {
      setTimeout(flush, 16);
    }
  };
  const push = (ev: TimelineEvent) => {
    queue.push(ev);
    schedule();
  };

  offs.push(
    engine.on("thread.item", (d) => push({ type: "item", threadId: d.thread_id, item: d.item })),
    engine.on("thread.item_delta", (d) => push({ type: "delta", threadId: d.thread_id, delta: d })),
    engine.on("thread.turn", (d) => push({ type: "turn", threadId: d.thread_id, turn: d.turn })),
    engine.on("thread.queued", (d) => push({ type: "queued", threadId: d.thread_id, queued: d.queued })),
    engine.on("thread.reset", (d) => {
      // What came before the reset no longer applies: drop it, then ask again.
      queue = queue.filter((ev) => ev.threadId !== d.thread_id);
      refetchThreadDetail(d.thread_id);
    }),
    engine.on("thread.updated", (t) => {
      upsertThread(t);
      push({ type: "thread", threadId: t.id, thread: t });
    }),
    engine.on("thread.deleted", (d) => {
      flush();
      removeThread(d.thread_id);
      dropThreadDetail(d.thread_id);
    }),
    engine.on("settings.changed", (settings) => useSettingsStore.setState({ settings: withUnsentUi(settings), status: "ready", error: null })),
    engine.on("providers.changed", ({ providers }) =>
      useProvidersStore.setState({ ...forDisplay(providers), status: "ready", error: null }),
    ),
    engine.on("providers.limits", (l) =>
      useProvidersStore.setState((s) => ({ limits: { ...s.limits, [l.provider_id]: l } })),
    ),
    engine.on("projects.changed", ({ projects }) => useProjectsStore.setState({ projects, status: "ready", error: null })),
    engine.on("git.changed", (g) => putGitStatus(g)),
    engine.on("issues.changed", (d) => issuesChanged(d.project_id)),
    engine.on("jobs.changed", (d) => jobsChanged(d.project_id)),
    engine.on("plugins.changed", ({ plugins }) => usePluginsStore.setState({ plugins })),
  );

  // Key bindings follow the settings.
  let lastBindings: unknown = null;
  offs.push(
    useSettingsStore.subscribe((s) => {
      const kb = s.settings?.keybindings;
      if (kb && kb !== lastBindings) {
        lastBindings = kb;
        setKeybindingOverrides(kb);
      }
    }),
  );

  // ---- Connection ----
  const onState = () => {
    const state = engine.state;
    const prev = useConnectionStore.getState();
    useConnectionStore.setState({ state });
    if (state.status !== "open") return;
    if (!prev.everOpened) {
      useConnectionStore.setState({ everOpened: true });
      void Promise.all([loadSettings(), loadProviders(), loadProjects()]);
    } else if (prev.state.status !== "open") {
      void resyncAll();
    }
  };
  offs.push(engine.onState(onState));
  onState();

  return () => {
    for (const off of offs) off();
  };
}

/** Fetches again everything the UI has loaded. */
export async function resyncAll(): Promise<void> {
  useConnectionStore.setState({ resyncing: true });
  try {
    await Promise.all([
      loadSettings(),
      loadProviders(),
      loadProjects(),
      reloadThreadLists(),
      reloadThreadDetails(),
      reloadGitStatuses(),
      reloadIssues(),
      reloadJobs(),
      reloadPlugins(),
    ]);
  } finally {
    useConnectionStore.setState({ resyncing: false });
  }
}
