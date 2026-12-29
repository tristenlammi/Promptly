import { Bot, Pencil, Plus, RotateCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Badge, Button, Callout, ConfirmDialog, EmptyState, IconButton, Input, SegmentedControl, Select, Spinner, toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { AgentDef, AgentEntry, AgentScope, ProviderInfo } from "@/protocol";
import { useProjects, useProviders } from "@/stores";
import { SectionTitle } from "./ui";

const EVERY_PROJECT = "*";
/** "The same model as the conversation": no model of its own. */
const SAME_MODEL = "*";
/** Names every Claude Code takes for "the current small, middle and large model". */
const SHORT_MODELS = [
  { value: "haiku", label: "Haiku (fast, cheap)" },
  { value: "sonnet", label: "Sonnet" },
  { value: "opus", label: "Opus (most capable)" },
];

export const helperNameOk = (name: string) => /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/.test(name);

/** `Read, Bash(git log:*, git diff:*)` as its tools: commas inside brackets do not split. */
export function splitTools(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const c of text) {
    if (c === "(") depth++;
    if (c === ")") depth = Math.max(0, depth - 1);
    if ((c === "," || c === "\n") && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out.map((t) => t.trim()).filter(Boolean);
}

function modelLabel(model: string | null | undefined): string {
  if (!model) return "Same model as the thread";
  return SHORT_MODELS.find((m) => m.value === model)?.label.replace(/ \(.*/, "") ?? model;
}

/**
 * The person's own helper agents (sub-agents): each has a name, a line saying when to use
 * it, a model and instructions. The main agent hands work to one when the work fits, so a
 * cheap model can do the searching while the capable one does the thinking. They are kept
 * where the agent's own program keeps them, so they work in its terminal too.
 */
export function HelpersSection() {
  const providers = useProviders();
  const able = useMemo(() => providers.filter((p) => p.installed && p.capabilities.custom_agents), [providers]);
  const { projects } = useProjects();
  const [providerId, setProviderId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState(EVERY_PROJECT);
  const provider = able.find((p) => p.id === providerId) ?? able[0] ?? null;

  const [entries, setEntries] = useState<AgentEntry[] | null>(null);
  const [unreadable, setUnreadable] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The helper being changed, "new" for a new one, null when the form is shut. */
  const [editing, setEditing] = useState<AgentEntry | "new" | null>(null);
  const [removing, setRemoving] = useState<AgentEntry | null>(null);
  const round = useRef(0);
  const realProject = projectId === EVERY_PROJECT ? null : projectId;

  const load = useCallback(async () => {
    if (!provider) return;
    const mine = ++round.current;
    setLoading(true);
    setError(null);
    try {
      const got = await call("agents.list", { provider_id: provider.id, project_id: realProject });
      if (mine !== round.current) return;
      setEntries(got.agents);
      setUnreadable(got.unreadable);
    } catch (e) {
      if (mine !== round.current) return;
      setError(errorMessage(e));
      setEntries(null);
    } finally {
      if (mine === round.current) setLoading(false);
    }
  }, [provider, realProject]);

  useEffect(() => {
    setEntries(null);
    setEditing(null);
    void load();
  }, [load]);

  const intro = "Your own sub-agents: helpers the main agent hands work to, each with its own model and instructions.";

  if (!able.length) {
    return (
      <section>
        <SectionTitle title="Helper agents" intro={intro} />
        <EmptyState
          compact
          icon={<Bot />}
          title="No agent here can have its helpers managed yet"
          description="Claude Code can, once it is installed. For other agents, use the agent's own program."
        />
      </section>
    );
  }

  const project = projects.find((p) => p.id === projectId) ?? null;

  return (
    <section>
      <SectionTitle
        title="Helper agents"
        intro={
          <>
            {intro} {provider?.name} keeps these as files, so one made here also works in its terminal. Threads see a new or changed helper from their
            next message after the agent restarts; new threads see it at once.
          </>
        }
        action={
          <>
            <IconButton size="sm" label="Read the helpers again" icon={<RotateCw />} disabled={loading} onClick={() => void load()} />
            <Button size="sm" variant="primary" icon={<Plus />} onClick={() => setEditing("new")}>
              New helper
            </Button>
          </>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        {able.length > 1 ? (
          <Select size="sm" aria-label="Agent" value={provider?.id ?? ""} onChange={(v) => setProviderId(v)} options={able.map((p) => ({ value: p.id, label: p.name }))} />
        ) : null}
        <Select
          size="sm"
          aria-label="Project"
          value={projectId}
          onChange={setProjectId}
          options={[{ value: EVERY_PROJECT, label: "Every project (your own helpers)" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
        />
        {loading ? <Spinner size="sm" label="Reading the helpers" /> : null}
      </div>

      {editing && provider ? (
        <HelperForm
          key={editing === "new" ? "new" : `${editing.scope}:${editing.agent.name}`}
          provider={provider}
          project={project}
          entry={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}

      {error ? (
        <Callout tone="danger" title="The helpers couldn't be read" action={<Button size="sm" onClick={() => void load()}>Try again</Button>}>
          {error}
        </Callout>
      ) : entries && entries.length === 0 ? (
        <EmptyState
          compact
          icon={<Bot />}
          title={project ? `No helpers for ${project.name} yet` : "No helpers yet"}
          description="Make one for a job you hand out often: running the tests, searching the code, reviewing a change."
        />
      ) : entries ? (
        <ul className="divide-y divide-border-subtle rounded-card border border-border bg-surface" aria-label="Helper agents">
          {entries.map((e) => (
            <li key={`${e.scope}:${e.path}`} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="truncate font-mono text-sm font-medium text-fg">{e.agent.name}</span>
                  <Badge tone={e.agent.model ? "accent" : "neutral"}>{modelLabel(e.agent.model)}</Badge>
                  <span className="shrink-0 text-xs text-fg-subtle">{e.scope === "project" ? (project?.name ?? "This project") : "All my projects"}</span>
                  {e.hidden_by_project ? (
                    <span className="shrink-0 text-xs text-warning-text" title="A helper of this project has the same name, so that one is used here.">
                      Not used here
                    </span>
                  ) : null}
                </div>
                <div className="truncate text-xs text-fg-muted" title={e.agent.description}>
                  {e.agent.description || "No description: the agent won't know when to use it."}
                </div>
              </div>
              <IconButton size="sm" label={`Change ${e.agent.name}`} icon={<Pencil />} onClick={() => setEditing(e)} />
              <IconButton size="sm" label={`Remove ${e.agent.name}`} icon={<Trash2 />} onClick={() => setRemoving(e)} />
            </li>
          ))}
        </ul>
      ) : null}

      {unreadable.length ? (
        <p className="mt-2 text-xs text-fg-subtle">
          {unreadable.length === 1 ? "One file" : `${unreadable.length} files`} in the helpers' folder could not be read as a helper and{" "}
          {unreadable.length === 1 ? "was" : "were"} left alone: <span className="font-mono">{unreadable.slice(0, 3).join(", ")}</span>
          {unreadable.length > 3 ? " and more" : ""}.
        </p>
      ) : null}

      {entries?.length ? (
        <p className="mt-2 text-xs text-fg-subtle">
          To use one, ask for it by name in a thread ("use the {entries[0]!.agent.name} helper to…"), or let the agent pick it from its description.
        </p>
      ) : null}

      <ConfirmDialog
        open={!!removing}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.agent.name ?? "this helper"}?`}
        description={`Its file is deleted (${removing?.path ?? ""}), so ${provider?.name ?? "the agent"} forgets it here and in its terminal.`}
        confirmLabel="Remove"
        destructive
        onConfirm={async () => {
          if (!removing || !provider) return;
          await call("agents.remove", { provider_id: provider.id, project_id: realProject, scope: removing.scope, name: removing.agent.name });
          toast.success(`${removing.agent.name} removed`);
          setRemoving(null);
          void load();
        }}
      />
    </section>
  );
}

function HelperForm({
  provider,
  project,
  entry,
  onClose,
  onSaved,
}: {
  provider: ProviderInfo;
  project: { id: string; name: string } | null;
  entry: AgentEntry | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const was = entry?.agent ?? null;
  const [name, setName] = useState(was?.name ?? "");
  const [description, setDescription] = useState(was?.description ?? "");
  const [model, setModel] = useState(was?.model ?? SAME_MODEL);
  const [tools, setTools] = useState((was?.tools ?? []).join(", "));
  const [prompt, setPrompt] = useState(was?.prompt ?? "");
  const [scope, setScope] = useState<AgentScope>(entry?.scope ?? (project ? "project" : "user"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const models = useMemo(() => {
    const out = [{ value: SAME_MODEL, label: "Same model as the thread" }, ...SHORT_MODELS];
    // "default" is the agent's own pick, which is what "same as the thread" already gives.
    for (const m of provider.models) if (m.id !== "default" && !out.some((o) => o.value === m.id)) out.push({ value: m.id, label: `${m.name} (exactly this one)` });
    if (!out.some((o) => o.value === model)) out.push({ value: model, label: model });
    return out;
  }, [provider.models, model]);

  const nameOk = helperNameOk(name);
  const ready = nameOk && description.trim() !== "" && prompt.trim() !== "" && !busy;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    const agent: AgentDef = { name, description: description.trim(), model: model === SAME_MODEL ? null : model, tools: splitTools(tools), prompt };
    setBusy(true);
    setError(null);
    try {
      await call("agents.save", {
        provider_id: provider.id,
        project_id: scope === "project" ? (project?.id ?? null) : null,
        scope,
        agent,
        replaces: was?.name ?? null,
      });
      toast.success(was ? `${name} saved` : `${name} made`);
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const title = was ? `Change ${was.name}` : "New helper";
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
            placeholder="test-runner"
            value={name}
            invalid={name !== "" && !nameOk}
            onChange={(e) => setName(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            autoFocus={!was}
          />
          <span className="mt-1 block text-fg-subtle">Lower-case letters, digits and dashes.</span>
        </label>
        <div className="text-xs text-fg-muted">
          Model
          <div className="mt-1">
            <Select size="sm" aria-label="Model" value={model} onChange={setModel} options={models} />
          </div>
        </div>
      </div>

      <label className="mt-3 block text-xs text-fg-muted">
        When to use it
        <Input
          size="sm"
          className="mt-1"
          aria-label="When to use it"
          placeholder="Runs the tests and reports what failed. Use after any change to the code."
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          autoComplete="off"
        />
        <span className="mt-1 block text-fg-subtle">The main agent reads this to decide when to hand work over.</span>
      </label>

      <label className="mt-3 block text-xs text-fg-muted">
        Instructions
        <textarea
          aria-label="Instructions"
          className="focus-ring mt-1 block h-36 w-full resize-y rounded-md border border-border bg-canvas px-2 py-1.5 text-sm text-fg"
          placeholder={"You run this project's tests.\n\nRun them, then reply with only the tests that failed and the first error of each."}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <span className="mt-1 block text-fg-subtle">What the helper is told before each job. It starts fresh every time and sees only the job it is handed.</span>
      </label>

      <label className="mt-3 block text-xs text-fg-muted">
        Tools (optional)
        <Input
          size="sm"
          className="mt-1 font-mono"
          aria-label="Tools"
          placeholder="Read, Grep, Glob, Bash"
          value={tools}
          onChange={(e) => setTools(e.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
        <span className="mt-1 block text-fg-subtle">Separated by commas. Empty: every tool the thread has. Your permission rules and approvals apply to a helper too.</span>
      </label>

      {!was ? (
        <div className="mt-3 text-xs text-fg-muted">
          For
          <div className="mt-1">
            <SegmentedControl<AgentScope>
              size="sm"
              aria-label="Who the helper is for"
              value={scope}
              onChange={setScope}
              segments={[...(project ? [{ value: "project" as const, label: project.name }] : []), { value: "user" as const, label: "All my projects" }]}
            />
          </div>
          <span className="mt-1 block text-fg-subtle">
            {scope === "project"
              ? "A file in the project's .claude/agents folder, shared with everyone who works on it."
              : project
                ? "A file in your own Claude Code folder, for every project."
                : "A file in your own Claude Code folder, for every project. Pick a project above to make one for it alone."}
          </span>
        </div>
      ) : (
        <p className="mt-3 truncate font-mono text-xs text-fg-subtle" title={entry?.path}>
          {entry?.path}
        </p>
      )}

      {error ? (
        <Callout tone="danger" className="mt-3">
          {error}
        </Callout>
      ) : null}

      <div className="mt-3 flex justify-end gap-2">
        <Button size="sm" variant="ghost" type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={!ready}>
          {busy ? "Saving…" : was ? "Save" : "Make the helper"}
        </Button>
      </div>
    </form>
  );
}
