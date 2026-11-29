import { useState } from "react";

import type { CrewInfo, CrewMember } from "@/api/projects";
import { cn } from "@/utils/cn";

import { CrewPicker } from "./crew";
import { CrewBuilder } from "./crewBuilder";

/**
 * Setting up a crew, two ways: "Simple" (tick models and what each one is)
 * or "Advanced" (the map, with members under members and the owner's own
 * instructions for each). Both save the same list. The choice is remembered
 * in this browser for the project; a crew with members under other members
 * can only be changed on the map.
 */

export type CrewMode = "simple" | "advanced";

const key = (projectId: string) => `promptly.projects.crew-mode.${projectId}`;

export function loadMode(projectId: string): CrewMode | null {
  try {
    const v = window.localStorage.getItem(key(projectId));
    return v === "simple" || v === "advanced" ? v : null;
  } catch {
    return null;
  }
}

export function saveMode(projectId: string, mode: CrewMode): void {
  try {
    window.localStorage.setItem(key(projectId), mode);
  } catch {
    // Not kept: it is asked again next time.
  }
}

/** Whether the crew is more than one level (then only the map can change it without losing that). */
export function isTree(members: CrewMember[]): boolean {
  return members.some((m) => !!m.parent);
}

export function CrewSetup({
  projectId,
  info,
  busy,
  error,
  onSave,
  onCancel,
  initial,
}: {
  projectId: string;
  info: CrewInfo;
  busy: boolean;
  error: string | null;
  onSave: (members: CrewMember[]) => void;
  onCancel: () => void;
  initial?: CrewMode | null;
}) {
  const tree = isTree(info.members);
  const [mode, setMode] = useState<CrewMode>(() => (tree ? "advanced" : (initial ?? loadMode(projectId) ?? "simple")));
  const choose = (m: CrewMode) => {
    setMode(m);
    saveMode(projectId, m);
  };
  const tab = (m: CrewMode, label: string, hint: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === m}
      data-testid={`crew-mode-${m}`}
      disabled={m === "simple" && tree}
      title={m === "simple" && tree ? "This crew has members under other members: change it on the map." : hint}
      onClick={() => choose(m)}
      className={cn(
        "min-h-[36px] flex-1 border-b-2 px-3 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50",
        mode === m ? "border-[#D97757] text-[var(--text)]" : "border-transparent text-[var(--text-muted)] hover:text-[var(--text)]"
      )}
    >
      {label}
    </button>
  );
  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label="How to set up the crew" className="flex border-b border-[var(--border)]">
        {tab("simple", "Simple", "Tick the models to use and what each one does.")}
        {tab("advanced", "Advanced", "Build the crew as a map: members under members, each with your own instructions.")}
      </div>
      {mode === "simple" ? <CrewPicker info={info} busy={busy} error={error} onSave={onSave} onCancel={onCancel} /> : <CrewBuilder info={info} busy={busy} error={error} onSave={onSave} onCancel={onCancel} />}
    </div>
  );
}
