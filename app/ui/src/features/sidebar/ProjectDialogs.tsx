import { Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { Button, Checkbox, ConfirmDialog, Dialog, Field, IconButton, Input, Select, type SelectOption } from "@/components/ui";
import { useCurrentProjectId } from "@/app/context";
import { navigate } from "@/app/router";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Project, ProjectScript, WorktreeLeft } from "@/protocol";
import { useProviders, useSettings, useThreads } from "@/stores";
import { addProject, removeProject } from "./ops";

/** For a plain browser tab, where there is no system folder dialog: paste the folder's path. */
export function AddProjectDialog({ onClose }: { onClose: () => void }) {
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = async () => {
    if (!path.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await addProject(path);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !busy) onClose();
      }}
      title="Add a project"
      description="A folder on this computer that the agents will work in."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!path.trim()} onClick={() => void add()}>
            Add project
          </Button>
        </>
      }
    >
      <Field label="Folder" htmlFor="add-project-path" error={error} hint="The full path, for example /home/you/code/my-app.">
        <Input
          id="add-project-path"
          autoFocus
          placeholder="/home/you/code/my-app"
          value={path}
          spellCheck={false}
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void add();
          }}
        />
      </Field>
    </Dialog>
  );
}

/**
 * Removing a project from the app never touches its folder, and the dialog says so. The folders
 * of worktree threads stay on disk unless the box is ticked (the engine forgets the project at
 * once, so this is the only moment to ask). Whichever stay are listed afterwards, each with why
 * when removing it was asked for.
 */
export function RemoveProjectDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const currentProject = useCurrentProjectId();
  const { threads } = useThreads(project.id, { includeArchived: true });
  const worktrees = threads.filter((t) => t.workspace.kind === "worktree");
  const [alsoWorktrees, setAlsoWorktrees] = useState(false);
  const [left, setLeft] = useState<WorktreeLeft[] | null>(null);
  // The confirm dialog closes itself on success; with worktrees left it must give way to the list.
  const keepOpen = useRef(false);

  if (left) {
    return (
      <Dialog
        open
        onOpenChange={(o) => {
          if (!o) onClose();
        }}
        title={`${project.name} was removed`}
        description="These worktrees are still on disk. Delete their folders yourself when you no longer need them."
        footer={<Button onClick={onClose}>Done</Button>}
      >
        <ul className="flex flex-col gap-2 pb-1" aria-label="Worktrees still on disk">
          {left.map((w) => (
            <li key={w.thread_id} className="rounded-md border border-border-subtle px-3 py-2 text-sm">
              <p className="font-medium text-fg">{w.title}</p>
              <p className="break-all font-mono text-xs text-fg-muted">
                {w.path}
                {w.branch ? ` (${w.branch})` : ""}
              </p>
              {w.reason ? <p className="mt-1 text-xs text-danger-text">Not removed: {w.reason}</p> : null}
            </li>
          ))}
        </ul>
      </Dialog>
    );
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => {
        if (!o && !keepOpen.current) onClose();
      }}
      destructive
      title={`Remove ${project.name} from the app?`}
      description="Its threads are forgotten here. The folder itself and everything in it is never touched."
      confirmLabel="Remove project"
      onConfirm={async () => {
        const stay = await removeProject(project.id, alsoWorktrees);
        if (currentProject === project.id) navigate({ name: "home" });
        if (stay.length > 0) {
          keepOpen.current = true;
          setLeft(stay);
        }
      }}
    >
      {worktrees.length > 0 ? (
        <Checkbox
          checked={alsoWorktrees}
          onChange={setAlsoWorktrees}
          label={`Also remove ${worktrees.length === 1 ? "its worktree" : `their ${worktrees.length} worktrees`} and branches`}
          description="Each goes only if it has no uncommitted work; otherwise it stays on disk and is listed next."
        />
      ) : null}
    </ConfirmDialog>
  );
}

const DEFAULT = "__default__";

/** A project's defaults for new threads, its setup command and its scripts. */
export function ProjectSettingsDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const providers = useProviders();
  const settings = useSettings();
  const [provider, setProvider] = useState(project.default_provider ?? DEFAULT);
  const [model, setModel] = useState(project.default_model ?? DEFAULT);
  const [setup, setSetup] = useState(project.setup_command ?? "");
  const [scripts, setScripts] = useState<ProjectScript[]>(project.scripts.map((s) => ({ ...s })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveProviderId = provider !== DEFAULT ? provider : settings?.default_provider;
  const models = providers.find((p) => p.id === effectiveProviderId)?.models ?? [];

  const providerOptions: SelectOption[] = [
    { value: DEFAULT, label: "The app's default" },
    ...providers.map((p) => ({ value: p.id, label: p.name })),
  ];
  const modelOptions: SelectOption[] = [{ value: DEFAULT, label: "The agent's default" }, ...models.map((m) => ({ value: m.id, label: m.name }))];

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await call("projects.update", {
        project_id: project.id,
        default_provider: provider === DEFAULT ? null : provider,
        default_model: model === DEFAULT || !models.some((m) => m.id === model) ? null : model,
        setup_command: setup.trim() || null,
        scripts: scripts.filter((s) => s.name.trim() && s.command.trim()).map((s) => ({ name: s.name.trim(), command: s.command.trim() })),
      });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  const setScript = (i: number, patch: Partial<ProjectScript>) =>
    setScripts((list) => list.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !busy) onClose();
      }}
      title="Project settings"
      description={project.name}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pb-1">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Default agent" htmlFor="ps-provider">
            <Select
              id="ps-provider"
              value={provider}
              onChange={(v) => {
                setProvider(v);
                setModel(DEFAULT);
              }}
              options={providerOptions}
            />
          </Field>
          <Field label="Default model" htmlFor="ps-model">
            <Select id="ps-model" value={model} onChange={setModel} options={modelOptions} />
          </Field>
        </div>
        <Field
          label="Setup command"
          htmlFor="ps-setup"
          hint="Runs in every new worktree of this project before the first turn, for example npm install."
        >
          <Input id="ps-setup" value={setup} onChange={(e) => setSetup(e.target.value)} placeholder="npm install" spellCheck={false} />
        </Field>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-fg-muted">Scripts</span>
          <p className="text-xs text-fg-subtle">Commands you run often here. They are offered as buttons.</p>
          {scripts.map((s, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <Input aria-label={`Script ${i + 1} name`} className="w-24 shrink-0" placeholder="dev" value={s.name} onChange={(e) => setScript(i, { name: e.target.value })} />
              <Input
                aria-label={`Script ${i + 1} command`}
                className="min-w-0 flex-1"
                placeholder="npm run dev"
                spellCheck={false}
                value={s.command}
                onChange={(e) => setScript(i, { command: e.target.value })}
              />
              <IconButton size="sm" label={`Remove script ${i + 1}`} icon={<X />} onClick={() => setScripts((l) => l.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div>
            <Button size="sm" variant="ghost" icon={<Plus />} onClick={() => setScripts((l) => [...l, { name: "", command: "" }])}>
              Add a script
            </Button>
          </div>
        </div>
        <div className="flex flex-col items-start gap-1 border-t border-border-subtle pt-3">
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              onClose();
              navigate({ name: "project-setup", projectId: project.id });
            }}
          >
            Orchestrator, team and limits…
          </Button>
          <p className="text-xs text-fg-subtle">Who you talk to in this project, the models it hands work to, and how hard to push your subscriptions.</p>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-danger-text">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
