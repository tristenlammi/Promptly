import { Plus } from "lucide-react";
import { createElement, useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { Button, Dialog, Field, Input, SegmentedControl, Select, Textarea, toast, type SelectOption } from "@/components/ui";
import { confirmSecondChat, currentProjectForNewThread, secondChatNeedsNoAsking } from "@/app/actions";
import { ProviderSetupCallout } from "@/components/providers";
import { href, navigate } from "@/app/router";
import { isAway } from "@/lib/away";
import { registerCommand } from "@/lib/commands";
import { call } from "@/lib/engine";
import { APP_ACTIONS } from "@/lib/keys";
import { errorMessage } from "@/lib/engine/types";
import type { Access, Effort, GitBranch, Mode, NewWorkspace, ProviderInfo } from "@/protocol";
import { isProviderReady, lastUsedProject, upsertThread, useOrganising, useProjects, useProviders, useProvidersStore, useSettings, useThreads } from "@/stores";
import { defaultProviderId } from "./defaultProvider";
import { providerProblem } from "./model";

/** Which project the dialog starts on, and whether it is open. */
interface NewThreadStore {
  open: boolean;
  projectId: string | null;
  /** The project the person already said "Create anyway" for, though it has a Main chat. */
  confirmedFor: string | null;
  /** The message it begins with. */
  text: string;
}
const useNewThreadStore = create<NewThreadStore>(() => ({ open: false, projectId: null, confirmedFor: null, text: "" }));

/**
 * Opens the New thread dialog, on `projectId` or else the project in view. A project that
 * already has a Main chat asks first whether a second chat is really wanted.
 */
export function openNewThread(projectId?: string | null, text = ""): void {
  const target = projectId ?? currentProjectForNewThread();
  if (!target || secondChatNeedsNoAsking(target)) {
    useNewThreadStore.setState({ open: true, projectId: target, confirmedFor: null, text });
    return;
  }
  void confirmSecondChat(target).then((answer) => {
    if (answer === "create") useNewThreadStore.setState({ open: true, projectId: target, confirmedFor: target, text });
  });
}

export function closeNewThread(): void {
  useNewThreadStore.setState({ open: false });
}

/**
 * "New thread" is one flow: this dialog, with the message box focused, so the chord and Enter
 * make a thread with the defaults at once, and everything else is one Tab away. Registered for
 * the app's life: it works with the sidebar hidden (the frame mounts the dialog).
 */
registerCommand({
  id: "thread.new",
  title: "New thread…",
  group: "Thread",
  keywords: ["create", "start", "worktree", "agent", "model"],
  shortcut: APP_ACTIONS.newThread,
  icon: createElement(Plus),
  run: (args) => openNewThread(args?.projectId ?? null),
});

export function NewThreadDialog() {
  const { open, projectId, text } = useNewThreadStore();
  if (!open) return null;
  return <NewThreadForm initialProjectId={projectId} initialText={text} />;
}

const EFFORT_LABELS: Record<Effort, string> = {
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

const ACCESS_OPTIONS: SelectOption<Access>[] = [
  { value: "supervised", label: "Ask before changes", description: "Every edit, and every command that changes something, waits for a yes" },
  { value: "auto_edit", label: "Edit freely", description: "Works in its folder by itself, asks before installs and anything outside" },
  { value: "full_access", label: "Full access", description: "Never asks" },
];

interface Choices {
  projectId: string;
  providerId: string;
  model: string;
  effort: Effort | "none";
  mode: Mode;
  access: Access;
  where: "local" | "worktree";
  base: string;
  branch: string;
  message: string;
}

/** The first message's first line, cut short, as the thread's title. */
function titleFrom(message: string): string | null {
  const line = message.trim().split(/\r?\n/)[0]?.trim() ?? "";
  if (!line) return null;
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}

function NewThreadForm({ initialProjectId, initialText }: { initialProjectId: string | null; initialText: string }) {
  const { projects: every } = useProjects();
  const { archived } = useOrganising();
  const providers = useProviders();
  const settings = useSettings();
  // What the person changed; everything else follows the defaults, which may still be loading.
  const [picked, setPicked] = useState<Partial<Choices>>({});
  const [branches, setBranches] = useState<{ projectId: string; list: GitBranch[]; main: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const projectId = picked.projectId ?? initialProjectId ?? lastUsedProject(every, archived)?.id ?? "";
  // Archived projects are not offered, except the one this was opened for.
  const projects = every.filter((p) => !archived[p.id] || p.id === projectId);
  const project = projects.find((p) => p.id === projectId);

  const ready = useMemo(() => providers.filter(isProviderReady), [providers]);
  const providersStatus = useProvidersStore((s) => s.status);
  const { threads: knownThreads } = useThreads(null, { includeArchived: true });
  // Never the first agent that happens to be installed: a real one must not start by accident.
  const providerId =
    picked.providerId ??
    defaultProviderId({
      providers,
      projectDefault: project?.default_provider,
      settingsDefault: settings?.default_provider,
      threads: knownThreads,
    }) ??
    "";
  const provider: ProviderInfo | undefined = providers.find((p) => p.id === providerId);
  const models = provider?.models ?? [];

  const model =
    picked.model ??
    [project?.default_model, settings?.default_model].find((id) => id && models.some((m) => m.id === id)) ??
    models.find((m) => m.is_default)?.id ??
    models[0]?.id ??
    "";
  const modelInfo = models.find((m) => m.id === model);
  const efforts = modelInfo?.efforts ?? [];
  const effort: Effort | "none" =
    picked.effort ??
    (settings?.default_effort && efforts.includes(settings.default_effort) ? settings.default_effort : null) ??
    modelInfo?.default_effort ??
    "none";
  const mode: Mode = picked.mode ?? settings?.default_mode ?? "build";
  const wanted: Access = picked.access ?? settings?.default_access ?? "auto_edit";
  // Never asking is turned on at the computer only.
  const access: Access = wanted === "full_access" && isAway() ? "auto_edit" : wanted;
  const canWorktree = !!project?.is_git;
  const where: "local" | "worktree" = canWorktree ? (picked.where ?? (settings?.worktree_by_default ? "worktree" : "local")) : "local";

  // The branches to start a worktree from, once it is asked for.
  const wantBranches = where === "worktree" && !!project;
  useEffect(() => {
    if (!wantBranches || !projectId) return;
    let cancelled = false;
    call("git.branches", { workspace: { kind: "project", project_id: projectId } })
      .then((r) => {
        if (!cancelled) setBranches({ projectId, list: r.branches, main: r.default_branch ?? null });
      })
      .catch(() => {
        if (!cancelled) setBranches({ projectId, list: [], main: null });
      });
    return () => {
      cancelled = true;
    };
  }, [wantBranches, projectId]);
  const localBranches = branches?.projectId === projectId ? branches.list.filter((b) => !b.remote) : [];
  const base =
    picked.base ??
    (branches?.projectId === projectId
      ? (branches.main && localBranches.some((b) => b.name === branches.main) ? branches.main : localBranches.find((b) => b.current)?.name)
      : undefined) ??
    localBranches[0]?.name ??
    "";

  const message = picked.message ?? initialText;
  const pick = (p: Partial<Choices>) => setPicked((cur) => ({ ...cur, ...p }));

  const providerOptions: SelectOption[] = providers.map((p) => {
    const problem = providerProblem(p);
    return { value: p.id, label: p.name, description: problem ?? undefined, disabled: problem !== null };
  });
  const someUnavailable = providers.some((p) => providerProblem(p) !== null);

  const createLabel = provider
    ? `${message.trim() ? "Create and send" : "Create"} with ${provider.name}`
    : message.trim()
      ? "Create and send"
      : "Create thread";
  const canCreate = !!project && !!provider && isProviderReady(provider) && !busy && (where === "local" || !!base);

  const inFlight = useRef(false);
  const create = async () => {
    if (!canCreate || inFlight.current) return;
    inFlight.current = true;
    // Another project was picked in the dialog: it gets the same question as on the way in.
    if (projectId !== useNewThreadStore.getState().confirmedFor) {
      const answer = await confirmSecondChat(projectId);
      if (answer !== "create") {
        inFlight.current = false;
        if (answer === "open-main") closeNewThread();
        return;
      }
      useNewThreadStore.setState({ confirmedFor: projectId });
    }
    setBusy(true);
    setError(null);
    const text = message.trim();
    const workspace: NewWorkspace =
      where === "worktree" ? { kind: "worktree", base_branch: base || null, branch: picked.branch?.trim() || null } : { kind: "local" };
    let threadId: string;
    try {
      const thread = await call("threads.create", {
        project_id: projectId,
        provider_id: providerId,
        model: model || null,
        effort: effort === "none" ? null : effort,
        mode,
        access,
        workspace,
        title: titleFrom(text),
      });
      upsertThread(thread);
      threadId = thread.id;
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
      inFlight.current = false;
      return;
    }
    if (text) {
      try {
        await call("turns.start", {
          thread_id: threadId,
          input: [{ type: "text", text }],
          model: model || null,
          effort: effort === "none" ? null : effort,
          mode,
        });
      } catch (e) {
        // The thread exists: open it, and say why the message did not go.
        toast.error("The thread was made, but the message wasn't sent", { description: errorMessage(e) });
      }
    }
    closeNewThread();
    navigate({ name: "thread", threadId });
  };

  // Enter (or the button) before what the dialog depends on has arrived: the agents, the
  // settings, the branches of a worktree. Wait for them instead of dropping the key.
  const settling = providersStatus !== "ready" || !settings || (wantBranches && branches?.projectId !== projectId);
  const [sendWhenSettled, setSendWhenSettled] = useState(false);

  /** What Enter does: create the thread, or say what is missing. Never silent, never a guess. */
  const submit = () => {
    if (busy || inFlight.current) return;
    if (settling) {
      setSendWhenSettled(true);
      return;
    }
    if (!provider || !isProviderReady(provider)) {
      // No agent chosen: the person must pick one. Enter does nothing else.
      document.getElementById("nt-provider")?.focus();
      return;
    }
    if (!project) {
      setError("Pick a project to start in.");
      return;
    }
    if (where === "worktree" && !base) {
      setError("Pick a branch to start the worktree from.");
      return;
    }
    void create();
  };
  const latestSubmit = useRef(submit);
  useEffect(() => {
    latestSubmit.current = submit;
  });
  useEffect(() => {
    if (!sendWhenSettled || settling) return;
    setSendWhenSettled(false);
    latestSubmit.current();
  }, [sendWhenSettled, settling]);

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !busy) closeNewThread();
      }}
      title="New thread"
      description={project ? `In ${project.name}` : "Pick a project to start in."}
      footer={
        <>
          <Button variant="ghost" onClick={closeNewThread} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!canCreate} onClick={() => void create()}>
            {createLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pb-1">
        {projects.length > 1 || !project ? (
          <Field label="Project" htmlFor="nt-project">
            <Select
              id="nt-project"
              value={project?.id}
              onChange={(v) => pick({ projectId: v, base: undefined, where: undefined })}
              options={projects.map((p) => ({ value: p.id, label: p.name }))}
              placeholder="Choose a project"
            />
          </Field>
        ) : null}

        <ProviderSetupCallout onNavigate={closeNewThread} />

        <div className="grid grid-cols-2 gap-3">
          <Field
            label="Agent"
            htmlFor="nt-provider"
            hint={
              !providerId && ready.length > 0 ? (
                <span className="font-medium text-warning-text">Choose an agent</span>
              ) : someUnavailable ? (
                <>
                  Some agents can&apos;t be used yet.{" "}
                  <a className="underline" href={href({ name: "settings", section: "providers" })} onClick={closeNewThread}>
                    Set them up
                  </a>
                </>
              ) : undefined
            }
          >
            <Select
              id="nt-provider"
              value={providerId || undefined}
              onChange={(v) => pick({ providerId: v, model: undefined, effort: undefined })}
              options={providerOptions}
              placeholder="None chosen yet"
            />
          </Field>
          <Field label="Model" htmlFor="nt-model">
            <Select
              id="nt-model"
              value={model || undefined}
              onChange={(v) => pick({ model: v, effort: undefined })}
              options={models.map((m) => ({ value: m.id, label: m.name, description: m.description ?? undefined }))}
              placeholder="Default"
              disabled={models.length === 0}
            />
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {efforts.length > 0 ? (
            <Field label="Effort" htmlFor="nt-effort">
              <Select
                id="nt-effort"
                value={effort === "none" ? undefined : effort}
                onChange={(v) => pick({ effort: v })}
                options={efforts.map((e) => ({ value: e, label: EFFORT_LABELS[e] }))}
                placeholder="Default"
              />
            </Field>
          ) : null}
          <Field label="Mode">
            <SegmentedControl
              aria-label="Mode"
              value={mode}
              onChange={(v) => pick({ mode: v })}
              segments={[
                { value: "build", label: "Build" },
                { value: "plan", label: "Plan", disabled: provider ? !provider.capabilities.plan_mode : false },
              ]}
            />
          </Field>
          <Field label="Access" htmlFor="nt-access" className={efforts.length > 0 ? "col-span-2" : undefined}>
            <Select id="nt-access" value={access} onChange={(v) => pick({ access: v })} options={isAway() ? ACCESS_OPTIONS.filter((o) => o.value !== "full_access") : ACCESS_OPTIONS} />
          </Field>
        </div>

        {canWorktree ? (
          <div className="flex flex-col gap-2">
            <Field label="Where it works">
              <SegmentedControl
                aria-label="Where it works"
                value={where}
                onChange={(v) => pick({ where: v })}
                segments={[
                  { value: "local", label: "In the project folder" },
                  { value: "worktree", label: "In its own worktree" },
                ]}
              />
            </Field>
            {where === "worktree" ? (
              <div className="grid grid-cols-2 gap-3">
                <Field label="Start from" htmlFor="nt-base">
                  <Select
                    id="nt-base"
                    value={base || undefined}
                    onChange={(v) => pick({ base: v })}
                    options={localBranches.map((b) => ({ value: b.name, label: b.name }))}
                    placeholder="Loading…"
                    disabled={localBranches.length === 0}
                  />
                </Field>
                <Field label="Branch name" htmlFor="nt-branch" hint="Optional. Made up from the title if left empty.">
                  <Input
                    id="nt-branch"
                    value={picked.branch ?? ""}
                    onChange={(e) => pick({ branch: e.target.value })}
                    placeholder="my-change"
                    spellCheck={false}
                  />
                </Field>
              </div>
            ) : null}
          </div>
        ) : null}

        <Field label="First message" htmlFor="nt-message" hint="Optional. Enter creates the thread and sends it; Shift+Enter adds a line.">
          <Textarea
            id="nt-message"
            autoFocus
            minRows={3}
            maxRows={8}
            value={message}
            placeholder="What should it do?"
            onChange={(e) => pick({ message: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.altKey) return;
              // Enter that confirms an input method's text (keyCode 229, or still composing) is
              // the input method's, not ours.
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              submit();
            }}
          />
        </Field>

        {error ? (
          <p role="alert" className="text-sm text-danger-text">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
