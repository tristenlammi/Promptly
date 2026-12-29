import { Ban, Check, CircleHelp, Plus, X } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Button, Callout, Input, Select, toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { PermissionRules } from "@/protocol";
import { useProjects, useProviders } from "@/stores";
import { updateSettings, useSettingsStore } from "@/stores/settings";
import { SectionTitle } from "./ui";

const EVERY_PROJECT = "*";
const NONE: PermissionRules = { allow: [], ask: [], deny: [] };

type Kind = keyof PermissionRules;

const LISTS: { kind: Kind; title: string; hint: string; icon: ReactNode; example: string }[] = [
  {
    kind: "allow",
    title: "Allowed without asking",
    hint: "The agent does these without stopping for a yes, whatever the thread's access level.",
    icon: <Check className="size-3.5 text-success-text" aria-hidden />,
    example: "Bash(npm run *)",
  },
  {
    kind: "ask",
    title: "Always ask",
    hint: "The agent stops and asks before these, even in a thread with full access.",
    icon: <CircleHelp className="size-3.5 text-warning-text" aria-hidden />,
    example: "Bash(git push *)",
  },
  {
    kind: "deny",
    title: "Never allowed",
    hint: "The agent is refused these outright. This wins over everything else.",
    icon: <Ban className="size-3.5 text-danger-text" aria-hidden />,
    example: "Read(./.env)",
  },
];

/** A tool's name, with what it applies to in brackets after it if wanted. The engine checks again. */
export function ruleProblem(rule: string, existing: readonly string[]): string | null {
  const r = rule.trim();
  if (!r) return "Type a rule first.";
  if (r.length > 300) return "A rule is at most 300 characters.";
  if (!/^[A-Za-z_][\w:.*-]*(\(.+\))?$/.test(r)) return "A rule is a tool's name, with what it applies to in brackets after it if you like: Bash(npm run *), Edit, Read(./secrets/**).";
  if (existing.includes(r)) return "That rule is already in this list.";
  return null;
}

/**
 * What agents may do without asking, must always ask about, and may never do: for every
 * project, or for one. The app keeps these itself and hands them to the agent each time it
 * starts one. The agent's own settings are neither read nor changed, and their rules apply too.
 */
export function PermissionsSection() {
  const { projects } = useProjects();
  const providers = useProviders();
  const settings = useSettingsStore((s) => s.settings);
  const [projectId, setProjectId] = useState(EVERY_PROJECT);
  const [error, setError] = useState<string | null>(null);
  const project = projects.find((p) => p.id === projectId) ?? null;
  const rules: PermissionRules = (project ? project.permission_rules : settings?.permission_rules) ?? NONE;
  const takers = providers.filter((p) => p.installed && p.capabilities.permission_rules).map((p) => p.name);
  const others = providers.filter((p) => p.installed && !p.capabilities.permission_rules && p.id !== "fake").map((p) => p.name);

  const save = async (next: PermissionRules) => {
    setError(null);
    try {
      if (project) await call("projects.update", { project_id: project.id, permission_rules: next });
      else await updateSettings({ permission_rules: next });
    } catch (e) {
      setError(errorMessage(e));
      throw e;
    }
  };

  return (
    <section>
      <SectionTitle
        title="Permissions"
        intro={
          <>
            Rules for what agents may do without asking, must always ask about, and may never do. They are written the way {takers[0] ?? "Claude Code"} writes
            its own: a tool's name, with what it applies to in brackets, where <code className="font-mono text-xs">*</code> stands for anything. This app keeps
            them and hands them to the agent when it starts; a thread already open takes a change at its next message.
          </>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select
          size="sm"
          aria-label="Project"
          value={projectId}
          onChange={setProjectId}
          options={[{ value: EVERY_PROJECT, label: "Every project" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
        />
        <span className="text-xs text-fg-subtle">
          {project ? `These are added to the rules for every project, in ${project.name} only.` : "These apply in every project. Pick a project to add rules for it alone."}
        </span>
      </div>

      {error ? (
        <Callout tone="danger" className="mb-3">
          {error}
        </Callout>
      ) : null}

      <div className="flex flex-col gap-4">
        {LISTS.map((l) => (
          <RuleList
            key={`${projectId}:${l.kind}`}
            {...l}
            rules={rules[l.kind]}
            onChange={(list) => save({ ...rules, [l.kind]: list })}
          />
        ))}
      </div>

      <p className="mt-4 text-xs text-fg-subtle">
        Rules you have set in the agent's own settings still apply; they are not shown or changed here.
        {others.length ? ` ${others.join(" and ")} ${others.length === 1 ? "does" : "do"} not take these rules yet.` : ""}
      </p>
    </section>
  );
}

function RuleList({
  kind,
  title,
  hint,
  icon,
  example,
  rules,
  onChange,
}: {
  kind: Kind;
  title: string;
  hint: string;
  icon: ReactNode;
  example: string;
  rules: string[];
  onChange: (rules: string[]) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const bad = ruleProblem(draft, rules);
    if (bad) {
      setProblem(bad);
      return;
    }
    setBusy(true);
    try {
      await onChange([...rules, draft.trim()]);
      setDraft("");
      setProblem(null);
    } catch {
      // The page shows what the engine said.
    } finally {
      setBusy(false);
    }
  };
  const remove = async (rule: string) => {
    try {
      await onChange(rules.filter((r) => r !== rule));
    } catch {
      toast.error("Couldn't remove the rule");
    }
  };

  return (
    <div className="rounded-card border border-border bg-surface p-4" role="group" aria-label={title}>
      <h2 className="flex items-center gap-1.5 text-sm font-medium text-fg">
        {icon}
        {title}
      </h2>
      <p className="mt-0.5 text-xs text-fg-subtle">{hint}</p>
      {rules.length ? (
        <ul className="mt-2 flex flex-wrap gap-1.5" aria-label={`${title}: rules`}>
          {rules.map((r) => (
            <li key={r} className="inline-flex h-6 max-w-full items-center gap-1 rounded-md border border-border bg-subtle pl-2 font-mono text-xs text-fg">
              <span className="min-w-0 truncate" title={r}>
                {r}
              </span>
              <button
                type="button"
                aria-label={`Remove the rule ${r}`}
                onClick={() => void remove(r)}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle hover:bg-hover hover:text-fg focus-ring"
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-fg-subtle">No rules.</p>
      )}
      <form onSubmit={add} className="mt-2 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <Input
            size="sm"
            className="font-mono"
            aria-label={`Add a rule to "${title}"`}
            placeholder={example}
            value={draft}
            invalid={!!problem}
            onChange={(e) => {
              setDraft(e.target.value);
              if (problem) setProblem(null);
            }}
            autoComplete="off"
            spellCheck={false}
            data-rule-kind={kind}
          />
          {problem ? <p className="mt-1 text-xs text-danger-text">{problem}</p> : null}
        </div>
        <Button size="sm" type="submit" icon={<Plus />} disabled={busy || !draft.trim()}>
          Add
        </Button>
      </form>
    </div>
  );
}
