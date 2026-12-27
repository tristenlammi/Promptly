import { useAppInfoStore } from "./appInfo";
import { useConnectionStore } from "./connection";
import { useGitStore } from "./git";
import { useIssuesStore } from "./issues";
import { useJobsStore } from "./jobs";
import { usePluginsStore } from "./plugins";
import { useProjectsStore } from "./projects";
import { useProvidersStore } from "./providers";
import { useRunningStore } from "./running";
import { dropUnsentUi, useSettingsStore } from "./settings";
import { useThreadDetailStore } from "./threadDetail";
import { useThreadsStore } from "./threads";

/** Empties every store (between tests). */
export function resetStores(): void {
  useConnectionStore.setState({ state: { status: "connecting", attempt: 0 }, everOpened: false, resyncing: false });
  dropUnsentUi();
  useSettingsStore.setState({ settings: null, status: "idle", error: null });
  useProvidersStore.setState({ providers: [], status: "idle", error: null, refreshing: false, limits: {} });
  useProjectsStore.setState({ projects: [], status: "idle", error: null });
  useThreadsStore.setState({ byId: {}, lists: {} });
  useThreadDetailStore.setState({ details: {} });
  useGitStore.setState({ byWorkspace: {} });
  useIssuesStore.setState({ byProject: {} });
  useJobsStore.setState({ byProject: {} });
  usePluginsStore.setState({ plugins: [], offers: [], status: "idle", error: null });
  useAppInfoStore.setState({ info: null, loading: false });
  useRunningStore.setState({ servers: [], status: "idle", askedAt: 0 });
}
