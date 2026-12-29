import { Pencil, Plus, Trash2, Users } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { Badge, Button, Callout, ConfirmDialog, EmptyState, IconButton, Input, Select, Switch, toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Helper, ProviderInfo } from "@/protocol";
import { useProjects, useProviders } from "@/stores";
import { updateSettings, useSettingsStore } from "@/stores/settings";
import { SectionTitle } from "./ui";

const EVERY_PROJECT = "*";
const DEFAULT_MODEL = "*";
const NO_TEAM: Helper[] = [];

export const teamNameOk = (name: string) => /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/.test(name);

/** The models of an agent that can be picked by name ("default" is the agent's own pick). */
function modelsOf(provider: ProviderInfo | undefined) {
  return (provider?.models ?? []).filter((m) => m.id !== "default");
}

/**
 * The team: helpers a thread's agent can hand work to, each run by an agent and model of the
 * person's choosing. The app runs a helper itself, as that agent, in the thread's folder; the
 * leading agent gets a tool to hand it a task and read its answer.
 */
export function TeamSection() {
  const { projects } = useProjects();
  const providers = useProviders();
  const settings = useSettingsStore((s) => s.settings);
  const [projectId, setProjectId] = useState(EVERY_PROJECT);
  const [error, setError] = useState<string | null>(null);
  /** The index of the helper being changed, "new" for a new one, null when the form is shut. */
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const project = projects.find((p) => p.id === projectId) ?? null;
  const orchestrate = settings?.orchestrate ?? true;
  const edits = settings?.orchestrator_edits ?? true;
  const team: Helper[] = (project ? project.team : settings?.team) ?? NO_TEAM;
  const everywhere = project ? (settings?.team ?? NO_TEAM).filter((h) => !team.some((mine) => mine.name === h.name)) : NO_TEAM;
  const leaders = providers.filter((p) => p.installed && p.capabilities.team_lead && p.id !== "fake").map((p) => p.name);
  const runners = useMemo(() => providers.filter((p) => p.id !== "fake" || providers.length === 1), [providers]);

  const save = async (next: Helper[]) => {
    setError(null);
    try {
      if (project) await call("projects.update", { project_id: project.id, team: next });
      else await updateSettings({ team: next });
    } catch (e) {
      setError(errorMessage(e));
      throw e;
    }
  };

  return (
    <section>
      <SectionTitle
        title="Team"
        intro={
          <>
            Helpers that a thread's agent can hand work to, each run by the agent and model you choose: {leaders[0] ?? "Claude Code"} leading, with Gemini,
            Codex or another model doing the reading, the tests or a second opinion. Each helper uses that agent's own sign-in and plan. You see everything a
            helper does in the thread, and it asks before acting as that agent would in a thread of its own.
          </>
        }
        action={
          <Button size="sm" variant="primary" icon={<Plus />} onClick={() => setEditing("new")}>
            Add a helper
          </Button>
        }
      />

      <div className="mb-4 flex items-start justify-between gap-4 rounded-card border border-border bg-surface px-4 py-3">
        <div className="min-w-0">
          <div className="text-sm text-fg">The agent you talk to only coordinates</div>
          <p className="mt-0.5 text-xs text-fg-subtle">
            In a thread with a team, the agent plans, hands the work to helpers and checks what comes back, so it is free to answer you while they work, and it is
            told the moment one finishes. Off: the agent does the work itself and may hand some of it over.
          </p>
        </div>
        <Switch aria-label="The agent you talk to only coordinates" checked={orchestrate} onChange={(v) => void updateSettings({ orchestrate: v })} />
      </div>

      {orchestrate ? (
        <div className="mb-4 flex items-start justify-between gap-4 rounded-card border border-border bg-surface px-4 py-3">
          <div className="min-w-0">
            <div className="text-sm text-fg">It may do quick things itself</div>
            <p className="mt-0.5 text-xs text-fg-subtle">
              The coordinating agent still leans on its helpers, but makes a small change itself when that is plainly quicker than handing it over: a typo, a line or
              two, a small merge conflict. Off: it cannot edit files at all, and every change goes to a helper.
            </p>
          </div>
          <Switch aria-label="The coordinating agent may do quick things itself" checked={edits} onChange={(v) => void updateSettings({ orchestrator_edits: v })} />
        </div>
      ) : null}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select
          size="sm"
          aria-label="Project"
          value={projectId}
          onChange={(v) => {
            setProjectId(v);
            setEditing(null);
          }}
          options={[{ value: EVERY_PROJECT, label: "Every project" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
        />
        <span className="text-xs text-fg-subtle">
          {project ? `These are added to the team for every project, in ${project.name} only.` : "These helpers are in every project's team. Pick a project to add some for it alone."}
        </span>
      </div>

      {!leaders.length ? (
        <Callout tone="warning" className="mb-3">
          No agent installed here can lead a team yet. Claude Code can.
        </Callout>
      ) : null}
      {error ? (
        <Callout tone="danger" className="mb-3">
          {error}
        </Callout>
      ) : null}

      {editing !== null ? (
        <HelperForm
          key={editing === "new" ? "new" : team[editing]?.name}
          providers={runners}
          was={editing === "new" ? null : (team[editing] ?? null)}
          taken={team.filter((_, i) => i !== editing).map((h) => h.name)}
          onClose={() => setEditing(null)}
          onSave={async (h) => {
            await save(editing === "new" ? [...team, h] : team.map((old, i) => (i === editing ? h : old)));
            toast.success(editing === "new" ? `${h.name} joined the team` : `${h.name} saved`);
            setEditing(null);
          }}
        />
      ) : null}

      {team.length === 0 && everywhere.length === 0 ? (
        <EmptyState
          compact
          icon={<Users />}
          title={project ? `No helpers for ${project.name} yet` : "No helpers yet"}
          description="Add one, then ask a thread's agent to hand it a task: “have the reader helper find every place this function is called”."
        />
      ) : (
        <ul className="divide-y divide-border-subtle rounded-card border border-border bg-surface" aria-label="Helpers">
          {team.map((h, i) => (
            <HelperRow key={h.name} helper={h} providers={providers} onEdit={() => setEditing(i)} onRemove={() => setRemoving(i)} />
          ))}
          {everywhere.map((h) => (
            <HelperRow key={`all:${h.name}`} helper={h} providers={providers} note="Every project" />
          ))}
        </ul>
      )}

      {team.length || everywhere.length ? (
        <p className="mt-2 text-xs text-fg-subtle">
          A thread's agent learns of the team when it next starts: new threads at once, an open thread after it has been idle or the app restarts. Then ask
          it to hand work over, or let it decide from each helper's description.
        </p>
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing !== null ? (team[removing]?.name ?? "this helper") : "this helper"} from the team?`}
        description="Threads can no longer hand it work. What it did in earlier threads stays there."
        confirmLabel="Remove"
        destructive
        onConfirm={async () => {
          if (removing === null) return;
          const gone = team[removing];
          await save(team.filter((_, i) => i !== removing));
          if (gone) toast.success(`${gone.name} removed`);
          setRemoving(null);
        }}
      />
    </section>
  );
}

function HelperRow({ helper, providers, note, onEdit, onRemove }: { helper: Helper; providers: ProviderInfo[]; note?: string; onEdit?: () => void; onRemove?: () => void }) {
  const provider = providers.find((p) => p.id === helper.provider_id);
  const model = provider?.models.find((m) => m.id === helper.model)?.name ?? helper.model;
  const trouble = !provider ? "Unknown agent" : !provider.installed ? "Not installed" : provider.auth.status === "signed_out" ? "Not signed in" : null;
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="truncate font-mono text-sm font-medium text-fg">{helper.name}</span>
          <Badge tone="accent">
            {provider?.name ?? helper.provider_id}
            {model ? ` · ${model}` : ""}
          </Badge>
          {trouble ? <Badge tone="warning">{trouble}</Badge> : null}
          {helper.own_copy ? <span className="shrink-0 text-xs text-fg-subtle">Own copy</span> : null}
          {note ? <span className="shrink-0 text-xs text-fg-subtle">{note}</span> : null}
        </div>
        <div className="truncate text-xs text-fg-muted" title={helper.description}>
          {helper.description}
        </div>
      </div>
      {onEdit ? <IconButton size="sm" label={`Change ${helper.name}`} icon={<Pencil />} onClick={onEdit} /> : null}
      {onRemove ? <IconButton size="sm" label={`Remove ${helper.name}`} icon={<Trash2 />} onClick={onRemove} /> : null}
    </li>
  );
}

function HelperForm({
  providers,
  was,
  taken,
  onClose,
  onSave,
}: {
  providers: ProviderInfo[];
  was: Helper | null;
  taken: string[];
  onClose: () => void;
  onSave: (h: Helper) => Promise<void>;
}) {
  const first = providers.find((p) => p.installed) ?? providers[0];
  const [name, setName] = useState(was?.name ?? "");
  const [providerId, setProviderId] = useState(was?.provider_id ?? first?.id ?? "");
  const [model, setModel] = useState(was?.model ?? "");
  const [description, setDescription] = useState(was?.description ?? "");
  const [instructions, setInstructions] = useState(was?.instructions ?? "");
  const [ownCopy, setOwnCopy] = useState(was?.own_copy ?? false);
  const [busy, setBusy] = useState(false);

  const provider = providers.find((p) => p.id === providerId);
  const models = modelsOf(provider);
  const listed = models.length > 0 && (model === "" || models.some((m) => m.id === model));
  const nameOk = teamNameOk(name);
  const clash = taken.includes(name);
  const ready = nameOk && !clash && !!providerId && description.trim() !== "" && !busy;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      await onSave({ name, provider_id: providerId, model: model.trim() || null, effort: was?.effort ?? null, description: description.trim(), instructions: instructions.trim(), own_copy: ownCopy });
    } catch {
      // Shown above the form by the page.
    } finally {
      setBusy(false);
    }
  };

  const title = was ? `Change ${was.name}` : "Add a helper";
  return (
    <form onSubmit={submit} aria-label={title} className="mb-4 rounded-card border border-border bg-surface p-4">
      <h2 className="mb-2 text-sm font-medium text-fg">{title}</h2>
      <div className="flex flex-wrap gap-3">
        <label className="block min-w-40 flex-1 text-xs text-fg-muted">
          Name
          <Input
            size="sm"
            className="mt-1 font-mono"
            aria-label="Helper name"
            placeholder="reader"
            value={name}
            invalid={name !== "" && (!nameOk || clash)}
            onChange={(e) => setName(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            autoFocus={!was}
          />
          <span className={clash ? "mt-1 block text-danger-text" : "mt-1 block text-fg-subtle"}>
            {clash ? "Another helper here has that name." : "Lower-case letters, digits and dashes. The leading agent calls it by this."}
          </span>
        </label>
        <div className="text-xs text-fg-muted">
          Agent
          <div className="mt-1">
            <Select
              size="sm"
              aria-label="Agent"
              value={providerId}
              onChange={(v) => {
                setProviderId(v);
                setModel("");
              }}
              options={providers.map((p) => ({ value: p.id, label: p.installed ? p.name : `${p.name} (not installed)` }))}
            />
          </div>
        </div>
        <div className="min-w-40 text-xs text-fg-muted">
          Model
          <div className="mt-1">
            {listed ? (
              <Select
                size="sm"
                aria-label="Model"
                value={model || DEFAULT_MODEL}
                onChange={(v) => setModel(v === DEFAULT_MODEL ? "" : v)}
                options={[{ value: DEFAULT_MODEL, label: "The agent's default" }, ...models.map((m) => ({ value: m.id, label: m.name }))]}
              />
            ) : (
              <Input
                size="sm"
                className="font-mono"
                aria-label="Model"
                placeholder="The agent's default"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            )}
          </div>
        </div>
      </div>
      {provider && !provider.installed ? (
        <p className="mt-2 text-xs text-warning-text">{provider.name} is not installed on this computer, so this helper can't take work until it is.</p>
      ) : provider && !listed && !models.length ? (
        <p className="mt-2 text-xs text-fg-subtle">{provider.name} does not list its models here. Leave the model empty for its default, or type a model's name as {provider.name} writes it.</p>
      ) : null}

      <label className="mt-3 block text-xs text-fg-muted">
        What it is good for
        <Input
          size="sm"
          className="mt-1"
          aria-label="What it is good for"
          placeholder="Reads large amounts of code quickly and cheaply. Use for searching and summarising, not for edits."
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          autoComplete="off"
        />
        <span className="mt-1 block text-fg-subtle">The leading agent reads this to decide what to hand over.</span>
      </label>

      <label className="mt-3 block text-xs text-fg-muted">
        Standing instructions (optional)
        <textarea
          aria-label="Standing instructions"
          className="focus-ring mt-1 block h-24 w-full resize-y rounded-md border border-border bg-canvas px-2 py-1.5 text-sm text-fg"
          placeholder={"Never edit files. Answer with file paths and line numbers."}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
        />
        <span className="mt-1 block text-fg-subtle">Told to the helper before every task. It starts fresh each time and knows only the task it is handed.</span>
      </label>

      <div className="mt-3 flex items-start gap-3 text-xs text-fg-muted">
        <Switch aria-label="Works in its own copy of the project" checked={ownCopy} onChange={setOwnCopy} />
        <div>
          <div className="text-sm text-fg">Works in its own copy of the project</div>
          <div className="mt-0.5 text-fg-subtle">
            For helpers that change files. Each task gets a git worktree on a branch of its own, made from the last commit, so several helpers can edit at
            once without colliding. The helper commits there and the leading agent merges the branch. Off: it works in the thread's own folder. Needs the
            project to be a git repository.
          </div>
        </div>
      </div>

      <div className="mt-3 flex justify-end gap-2">
        <Button size="sm" variant="ghost" type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={!ready}>
          {busy ? "Saving…" : was ? "Save" : "Add to the team"}
        </Button>
      </div>
    </form>
  );
}
