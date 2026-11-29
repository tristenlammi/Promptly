import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";

import { projectsApi, type CrewInfo, type CrewMember, type CrewTemplate } from "@/api/projects";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { CrewPicker } from "./crew";
import { CrewBuilder } from "./crewBuilder";

/**
 * Setting up a crew, two ways: "Simple" (tick models and what each one is)
 * or "Advanced" (the map, with members under members and the owner's own
 * instructions for each). Both save the same list. The choice is remembered
 * in this browser for the project; a crew with members under other members
 * can only be changed on the map.
 *
 * A crew can also be started from a **saved team** (a crew's shape kept
 * under a name), and the crew in the form can be saved as one: what is in
 * the form right now, saved to the project yet or not. A saved team
 * is loaded into the form and saved like any crew, so every model in it is
 * checked again for this project.
 */

export type CrewMode = "simple" | "advanced";

const key = (projectId: string) => `promptly.projects.crew-mode.${projectId}`;
const muted = "text-[var(--text-muted)]";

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

/** Saved teams: start from one, or keep the crew in the form as one. Pure view; the page's queries are in ``CrewSetup``. */
export function SavedTeams({
  templates,
  hasCrew,
  busy,
  error,
  said,
  saveWhy,
  onUse,
  onSave,
  onDelete,
}: {
  templates: CrewTemplate[];
  /** There is a crew in the form to save as a team. */
  hasCrew: boolean;
  /** Why the crew in the form can't be saved as a team yet (what is wrong with it), if anything. */
  saveWhy?: string | null;
  busy: boolean;
  error: string | null;
  said: string | null;
  onUse: (t: CrewTemplate) => void;
  onSave: (name: string) => void;
  onDelete: (t: CrewTemplate) => void;
}) {
  const [picked, setPicked] = useState("");
  const [name, setName] = useState("");
  const chosen = templates.find((t) => t.id === picked) ?? null;
  if (!templates.length && !hasCrew) return null;
  const field = "h-9 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-[16px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none md:text-sm";
  return (
    <details data-testid="saved-teams" className="rounded-card border border-[var(--border)] px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium text-[var(--text)]">
        Saved teams <span className={cn("font-normal", muted)}>· {templates.length ? `${templates.length} saved` : "none yet"}</span>
      </summary>
      <div className="mt-2 flex flex-col gap-3">
        {templates.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="saved-team" className="text-xs font-medium text-[var(--text)]">
              Start from
            </label>
            <select id="saved-team" value={picked} onChange={(e) => setPicked(e.target.value)} className={cn(field, "flex-1")}>
              <option value="">Choose a saved team</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.members.filter((m) => !m.fallback).length} members)
                </option>
              ))}
            </select>
            <button type="button" data-testid="saved-team-use" disabled={!chosen} onClick={() => chosen && onUse(chosen)} className="text-sm font-medium text-[#D97757] hover:underline disabled:opacity-50">
              Put it in the form
            </button>
            <button type="button" disabled={!chosen || busy} onClick={() => chosen && onDelete(chosen)} className={cn("text-sm hover:underline disabled:opacity-50", muted)}>
              Delete
            </button>
          </div>
        )}
        {templates.length > 0 && <p className={cn("text-xs", muted)}>Nothing changes until you save the crew below. Every model in it is checked again for this project.</p>}
        {hasCrew && (
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) onSave(name.trim());
            }}
          >
            <label htmlFor="team-name" className="text-xs font-medium text-[var(--text)]">
              Save this crew as a team
            </label>
            <input id="team-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="A name for it" className={cn(field, "flex-1")} />
            <button type="submit" data-testid="saved-team-save" disabled={!name.trim() || busy || !!saveWhy} className="text-sm font-medium text-[#D97757] hover:underline disabled:opacity-50">
              Save as a team
            </button>
            <p data-testid="saved-team-what" className={cn("w-full text-xs", muted)}>
              {saveWhy ? `It can be saved as a team once this is put right: ${saveWhy}` : "Saves the crew as it is in the form below right now, with any changes you haven't saved to the project yet."}
            </p>
          </form>
        )}
        {(error || said) && (
          <p role={error ? "alert" : "status"} className={cn("text-xs", error ? "text-[var(--danger)]" : muted)}>
            {error ?? said}
          </p>
        )}
      </div>
    </details>
  );
}

export function CrewSetup({
  projectId,
  info,
  busy,
  error,
  onSave,
  onCancel,
  initial,
  saveLabel,
  onMode,
}: {
  projectId: string;
  info: CrewInfo;
  busy: boolean;
  error: string | null;
  onSave: (members: CrewMember[]) => void;
  onCancel: () => void;
  initial?: CrewMode | null;
  /** What the map's save button says, when it isn't the usual (changing a proposed team). */
  saveLabel?: string;
  /** Told which way is showing, so the dialog can give the map more room. */
  onMode?: (mode: CrewMode) => void;
}) {
  const qc = useQueryClient();
  // A saved team put in the form: the form starts again from it (nothing is saved until Save).
  const [loaded, setLoaded] = useState<CrewTemplate | null>(null);
  const shown: CrewInfo = loaded ? { ...info, members: loaded.members, has_crew: true } : info;
  const tree = isTree(shown.members);
  const [mode, setMode] = useState<CrewMode>(() => (tree ? "advanced" : (initial ?? loadMode(projectId) ?? "simple")));
  const now: CrewMode = tree ? "advanced" : mode;
  useEffect(() => onMode?.(now), [now, onMode]);
  const choose = (m: CrewMode) => {
    setMode(m);
    saveMode(projectId, m);
  };
  const templates = useQuery({ queryKey: ["projects", "crew-templates"], queryFn: projectsApi.crewTemplates, staleTime: 60_000, retry: false });
  const [teamError, setTeamError] = useState<string | null>(null);
  const [teamSaid, setTeamSaid] = useState<string | null>(null);
  const again = () => void qc.invalidateQueries({ queryKey: ["projects", "crew-templates"] });
  // What is in the form right now (Simple or the map), and what is wrong with it: "Save as a team" saves this, not the project's saved crew.
  const [form, setForm] = useState<{ members: CrewMember[]; problem: string | null }>({ members: shown.has_crew ? shown.members : [], problem: null });
  const onForm = useCallback((members: CrewMember[], problem: string | null) => setForm({ members, problem }), []);
  const keep = useMutation({
    mutationFn: (name: string) => projectsApi.saveCrewTemplate(projectId, name, form.members),
    onMutate: () => (setTeamError(null), setTeamSaid(null)),
    onSuccess: (t) => (setTeamSaid(`Saved as "${t.name}". You can start another project from it.`), again()),
    onError: (e) => setTeamError(apiErrorMessage(e, "The team couldn't be saved. Try again.")),
  });
  const drop = useMutation({
    mutationFn: (t: CrewTemplate) => projectsApi.deleteCrewTemplate(t.id),
    onMutate: () => (setTeamError(null), setTeamSaid(null)),
    onSuccess: again,
    onError: (e) => setTeamError(apiErrorMessage(e, "That team couldn't be deleted. Try again.")),
  });
  const tab = (m: CrewMode, label: string, hint: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={now === m}
      data-testid={`crew-mode-${m}`}
      disabled={m === "simple" && tree}
      title={m === "simple" && tree ? "This crew has members under other members: change it on the map." : hint}
      onClick={() => choose(m)}
      className={cn(
        "min-h-[36px] flex-1 border-b-2 px-3 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50",
        now === m ? "border-[#D97757] text-[var(--text)]" : "border-transparent text-[var(--text-muted)] hover:text-[var(--text)]"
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
      <SavedTeams
        templates={templates.data ?? []}
        hasCrew={form.members.length > 0}
        saveWhy={form.problem}
        busy={keep.isPending || drop.isPending}
        error={teamError}
        said={loaded ? `"${loaded.name}" is in the form below. Save the crew to use it.` : teamSaid}
        onUse={(t) => (setLoaded(t), setTeamError(null))}
        onSave={(name) => keep.mutate(name)}
        onDelete={(t) => drop.mutate(t)}
      />
      {now === "simple" ? (
        <CrewPicker key={loaded?.id ?? "own"} info={shown} busy={busy} error={error} onSave={onSave} onCancel={onCancel} onChange={onForm} />
      ) : (
        <CrewBuilder key={loaded?.id ?? "own"} info={shown} busy={busy} error={error} onSave={onSave} onCancel={onCancel} saveLabel={saveLabel} onChange={onForm} />
      )}
    </div>
  );
}
