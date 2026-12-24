import { create } from "zustand";
import { getLayout, setLayout, showRightTab } from "@/app/layout";

/** The helper's run the side panel was asked to show, and a count so asking twice works. */
export const useTeamFocus = create<{ runId: string | null; n: number }>(() => ({ runId: null, n: 0 }));

/** Shows the team in the side panel, at one helper's work when a run is named. */
export function showHelper(runId?: string | null): void {
  if (runId) useTeamFocus.setState((s) => ({ runId, n: s.n + 1 }));
  showRightTab("team", { toggle: false });
}

/** Opens the team in the side panel, or closes the panel when the team is what it shows. */
export function toggleTeam(): void {
  const l = getLayout();
  if (l.rightOpen && l.rightTab === "team") setLayout({ rightOpen: false });
  else showHelper();
}
