import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { projectsApi, type Computer, type Folder, type KnownFolder, type Project } from "@/api/projects";
import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { apiErrorMessage } from "@/utils/apiError";

import { useFolderPick } from "./pick";
import { FolderChooser } from "./views";

/**
 * "Move to another computer": the way out when a project's computer is gone
 * for good (or was connected afresh and is a new one here). The owner
 * chooses one of their connected computers, picks the folder again on it,
 * and the project is pointed there. Its conversations, budget and what it
 * has spent stay as they are.
 */

const field =
  "h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-[16px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/30";

/** Why it can't be moved yet, or null when it can. */
export function whyNotMove(project: Pick<Project, "computer" | "folder">, computer: Computer | null, folder: Folder | null, busy: boolean): string | null {
  if (busy) return "Stop the work that is going on (or waiting) first.";
  if (!computer) return "Choose a computer.";
  if (!computer.online) return "That computer isn't connected right now.";
  if (!folder) return "Choose the folder on that computer.";
  if (project.computer?.id === computer.id && project.folder.id === folder.id) return "The project is already on that folder.";
  return null;
}

export function MoveForm({
  project,
  computers,
  computerId,
  onComputer,
  folder,
  busy,
  saving,
  error,
  waiting,
  starting,
  minutes,
  known,
  onPick,
  onCancelPick,
  onUse,
  onMove,
  onClose,
}: {
  project: Project;
  computers: Computer[];
  computerId: string;
  onComputer: (id: string) => void;
  folder: Folder | null;
  /** Something is being worked on (or is paused) in the project. */
  busy: boolean;
  saving: boolean;
  error: string | null;
  waiting: boolean;
  starting: boolean;
  minutes: number;
  known: KnownFolder[];
  onPick: () => void;
  onCancelPick: () => void;
  onUse: (folder: Folder) => void;
  onMove: () => void;
  onClose: () => void;
}) {
  const computer = computers.find((c) => c.id === computerId) ?? null;
  const missing = whyNotMove(project, computer, folder, busy);
  if (computers.length === 0) {
    return (
      <div className="flex flex-col gap-3" data-testid="move-project">
        <p className="text-sm text-[var(--text)]">None of your computers is connected to Promptly. Connect the computer the folder is on first (Projects, then Computers), then come back here.</p>
        <div>
          <Button onClick={onClose}>Close</Button>
        </div>
      </div>
    );
  }
  return (
    <form
      data-testid="move-project"
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!missing && !saving) onMove();
      }}
    >
      <p className="text-sm text-[var(--text-muted)]">
        {project.computer ? `This project is on ${project.computer.name}, in the folder ${project.folder.name}.` : `This project's computer was removed. Its folder was ${project.folder.name}.`} Choose
        the computer the folder is on now, and choose the folder again there. The conversations, the budget and what was spent stay as they are.
      </p>
      <div>
        <label htmlFor="move-computer" className="mb-1.5 block text-sm font-medium text-[var(--text)]">
          Which computer
        </label>
        <select id="move-computer" value={computerId} onChange={(e) => onComputer(e.target.value)} className={field}>
          {computers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({c.online ? "connected" : "not connected"})
            </option>
          ))}
        </select>
        {computer && !computer.online && <p className="mt-1.5 text-xs text-[var(--text-muted)]">Open Promptly Desktop on {computer.name}, then come back.</p>}
      </div>
      <div>
        <p className="mb-1.5 text-sm font-medium text-[var(--text)]">Which folder</p>
        <FolderChooser
          computerName={computer?.name ?? null}
          online={computer?.online === true}
          folder={folder}
          waiting={waiting}
          starting={starting}
          minutes={minutes}
          known={known}
          onPick={onPick}
          onCancel={onCancelPick}
          onUse={onUse}
        />
      </div>
      <p className="text-xs text-[var(--text-muted)]">
        One thing does not come along: rewinding prompts from before the move. The saved states of the folder live on the computer it was on.
      </p>
      {error && <Callout>{error}</Callout>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={missing !== null} loading={saving}>
          Move the project here
        </Button>
        <Button type="button" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        {missing && <span className="text-sm text-[var(--text-muted)]">{missing}</span>}
      </div>
    </form>
  );
}

export function MoveProject({ project, busy, onMoved, onClose }: { project: Project; busy: boolean; onMoved: (p: Project) => void; onClose: () => void }) {
  const computers = useQuery({ queryKey: ["projects", "computers"], queryFn: projectsApi.computers, refetchInterval: 5000 });
  const list = computers.data ?? [];
  const [computerId, setComputerId] = useState("");
  const [folder, setFolder] = useState<Folder | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Start on a connected computer that isn't the one it is on, if there is one.
  useEffect(() => {
    if (list.length === 0 || list.some((c) => c.id === computerId)) return;
    setComputerId((list.find((c) => c.online && c.id !== project.computer?.id) ?? list.find((c) => c.online) ?? list[0]).id);
  }, [list, computerId, project.computer?.id]);
  const pick = useFolderPick(computerId, list.find((c) => c.id === computerId)?.online === true, setFolder);
  const move = useMutation({
    mutationFn: () => {
      if (!folder) throw new Error("not ready");
      return projectsApi.move(project.id, { runner_id: computerId, folder_id: folder.id });
    },
    onMutate: () => setError(null),
    onSuccess: onMoved,
    onError: (e) => setError(apiErrorMessage(e, "The project couldn't be moved. Try again.")),
  });
  return (
    <MoveForm
      project={project}
      computers={list}
      computerId={computerId}
      onComputer={(id) => {
        setComputerId(id);
        setFolder(null);
        setError(null);
      }}
      folder={folder}
      busy={busy}
      saving={move.isPending}
      error={error ?? pick.error}
      waiting={pick.waiting}
      starting={pick.starting}
      minutes={pick.minutes}
      known={pick.known}
      onPick={() => {
        setError(null);
        pick.start();
      }}
      onCancelPick={pick.cancel}
      onUse={setFolder}
      onMove={() => move.mutate()}
      onClose={onClose}
    />
  );
}
