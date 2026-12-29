import { Plus, Trash2, Webhook } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button, Callout, EmptyState, IconButton, Input, Select, toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Hook, HookEvent } from "@/protocol";
import { useProjects, useProviders } from "@/stores";
import { updateSettings, useSettingsStore } from "@/stores/settings";
import { SectionTitle } from "./ui";

const EVERY_PROJECT = "*";
const NO_HOOKS: Hook[] = [];

const EVENTS: { value: HookEvent; label: string; hint: string; tools: boolean }[] = [
  { value: "after_tool", label: "After a tool", hint: "After the agent edits a file or runs a command: format, lint.", tools: true },
  { value: "before_tool", label: "Before a tool", hint: "Before the agent uses a tool. If the command fails, the tool is stopped.", tools: true },
  { value: "turn_end", label: "When the agent finishes", hint: "When the agent ends its answer: run the tests, notify.", tools: false },
  { value: "message_sent", label: "When you send a message", hint: "When your message reaches the agent.", tools: false },
  { value: "session_start", label: "When the agent starts", hint: "When the agent's session starts in a thread.", tools: false },
];

export const eventLabel = (e: HookEvent) => EVENTS.find((x) => x.value === e)?.label ?? e;

/** Tool names with | between them, as the agent writes them. The engine checks again. */
export function matcherProblem(matcher: string): string | null {
  const m = matcher.trim();
  if (!m) return null;
  if (m.length > 200 || !/^[A-Za-z0-9_\-|*.:]+$/.test(m)) return "Use tool names with | between them: Edit|Write, Bash.";
  return null;
}

/**
 * Hooks: commands of the person's that the agent's program runs at moments in its work. The
 * app keeps them and hands them to the agent when it starts one; the agent's own settings are
 * neither read nor changed, and their hooks run as well.
 */
export function HooksSection() {
  const { projects } = useProjects();
  const providers = useProviders();
  const settings = useSettingsStore((s) => s.settings);
  const [projectId, setProjectId] = useState(EVERY_PROJECT);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const project = projects.find((p) => p.id === projectId) ?? null;
  const hooks: Hook[] = (project ? project.hooks : settings?.hooks) ?? NO_HOOKS;
  const takers = providers.filter((p) => p.installed && p.capabilities.hooks).map((p) => p.name);
  const others = providers.filter((p) => p.installed && !p.capabilities.hooks && p.id !== "fake").map((p) => p.name);

  const save = async (next: Hook[]) => {
    setError(null);
    try {
      if (project) await call("projects.update", { project_id: project.id, hooks: next });
      else await updateSettings({ hooks: next });
    } catch (e) {
      setError(errorMessage(e));
      throw e;
    }
  };

  return (
    <section>
      <SectionTitle
        title="Hooks"
        intro={
          <>
            Commands that run by themselves at moments in the agent's work: format a file after every edit, run the tests when the agent says it is done.
            They run on this computer as you, in the thread's folder, with no question asked, so add only commands you would run yourself. This app keeps
            them and hands them to {takers[0] ?? "Claude Code"} when it starts; a thread already open takes a change at its next message.
          </>
        }
        action={
          <Button size="sm" variant="primary" icon={<Plus />} onClick={() => setAdding(true)}>
            Add a hook
          </Button>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select
          size="sm"
          aria-label="Project"
          value={projectId}
          onChange={(v) => {
            setProjectId(v);
            setAdding(false);
          }}
          options={[{ value: EVERY_PROJECT, label: "Every project" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
        />
        <span className="text-xs text-fg-subtle">
          {project ? `These run in ${project.name} only, after the ones for every project.` : "These run in every project. Pick a project to add some for it alone."}
        </span>
      </div>

      {others.length && takers.length ? (
        <p className="mb-3 text-xs text-fg-subtle">
          {takers.join(", ")} runs these. {others.join(", ")} {others.length === 1 ? "does" : "do"} not take hooks from this app.
        </p>
      ) : null}
      {!takers.length ? (
        <Callout tone="warning" className="mb-3">
          No agent installed here takes hooks from this app yet. Claude Code does.
        </Callout>
      ) : null}
      {error ? (
        <Callout tone="danger" className="mb-3">
          {error}
        </Callout>
      ) : null}

      {adding ? (
        <AddHook
          onClose={() => setAdding(false)}
          onAdd={async (h) => {
            await save([...hooks, h]);
            toast.success("Hook added");
            setAdding(false);
          }}
        />
      ) : null}

      {hooks.length === 0 ? (
        <EmptyState
          compact
          icon={<Webhook />}
          title={project ? `No hooks for ${project.name} yet` : "No hooks yet"}
          description="A common first one: after a tool, for Edit|Write, run your formatter."
        />
      ) : (
        <ul className="divide-y divide-border-subtle rounded-card border border-border bg-surface" aria-label="Hooks">
          {hooks.map((h, i) => (
            <li key={`${i}:${h.event}:${h.command}`} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm text-fg">
                  <span className="font-medium">{eventLabel(h.event)}</span>
                  {h.matcher ? <span className="font-mono text-xs text-fg-muted">{h.matcher}</span> : null}
                </div>
                <div className="truncate font-mono text-xs text-fg-muted" title={h.command}>
                  {h.command}
                </div>
              </div>
              <IconButton
                size="sm"
                label={`Remove the hook: ${h.command}`}
                icon={<Trash2 />}
                onClick={() =>
                  void save(hooks.filter((_, j) => j !== i)).then(
                    () => toast.success("Hook removed"),
                    () => {},
                  )
                }
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function AddHook({ onClose, onAdd }: { onClose: () => void; onAdd: (h: Hook) => Promise<void> }) {
  const [event, setEvent] = useState<HookEvent>("after_tool");
  const [matcher, setMatcher] = useState("");
  const [command, setCommand] = useState("");
  const [busy, setBusy] = useState(false);
  const spec = EVENTS.find((e) => e.value === event)!;
  const problem = spec.tools ? matcherProblem(matcher) : null;
  const ready = command.trim() !== "" && !problem && !busy;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      await onAdd({ event, matcher: spec.tools && matcher.trim() ? matcher.trim() : null, command: command.trim() });
    } catch {
      // Shown above the form by the page.
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} aria-label="Add a hook" className="mb-4 rounded-card border border-border bg-surface p-4">
      <h2 className="mb-2 text-sm font-medium text-fg">Add a hook</h2>
      <div className="flex flex-wrap gap-3">
        <div className="text-xs text-fg-muted">
          When
          <div className="mt-1">
            <Select size="sm" aria-label="When" value={event} onChange={(v) => setEvent(v as HookEvent)} options={EVENTS.map((e) => ({ value: e.value, label: e.label }))} />
          </div>
        </div>
        {spec.tools ? (
          <label className="block min-w-40 flex-1 text-xs text-fg-muted">
            For which tools (optional)
            <Input
              size="sm"
              className="mt-1 font-mono"
              aria-label="For which tools"
              placeholder="Edit|Write"
              value={matcher}
              invalid={!!problem}
              onChange={(e) => setMatcher(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        ) : null}
      </div>
      <p className={problem ? "mt-1 text-xs text-danger-text" : "mt-1 text-xs text-fg-subtle"}>{problem ?? `${spec.hint}${spec.tools ? " Empty: every tool." : ""}`}</p>

      <label className="mt-3 block text-xs text-fg-muted">
        Command
        <Input
          size="sm"
          className="mt-1 font-mono"
          aria-label="Command"
          placeholder="npx prettier --write ."
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          autoFocus
        />
        <span className="mt-1 block text-fg-subtle">Runs in the thread's folder, as you, without asking. The agent's program hands it the details of what happened on its input.</span>
      </label>

      <div className="mt-3 flex justify-end gap-2">
        <Button size="sm" variant="ghost" type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={!ready}>
          {busy ? "Adding…" : "Add"}
        </Button>
      </div>
    </form>
  );
}
