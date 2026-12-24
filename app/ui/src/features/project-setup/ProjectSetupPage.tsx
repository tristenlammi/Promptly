import { ChevronDown, ChevronRight, Minus, Plus, X } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { navigate } from "@/app/router";
import { Button, Checkbox, ErrorState, Field, IconButton, Input, SegmentedControl, Select, Spinner, Switch, type SelectOption } from "@/components/ui";
import { DEFAULT_ISSUES, DIGEST_HOURS, FIXES_A_DAY, MODE_SEGMENTS, modeExplanation } from "@/features/issues";
import { MapCard } from "@/features/map/MapCard";
import { Connectors, Playbooks, Preferences, Shelf, Skills } from "@/features/brief/BriefCards";
import { PLANS_INFO, PLANS_ORDER } from "@/features/team/plans";
import { mergeTeam } from "@/features/team/team";
import { UsageMeters } from "@/features/usage";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { plural, tildePath } from "@/lib/format";
import type { AgentChoice, AppKind, Effort, Helper, HelperLoads, IssuesSetup, NotifyLevel, PlansMode, Project, ProviderInfo, Settings, UsagePolicy, UsagePreset } from "@/protocol";
import { loadProjects } from "@/stores/projects";
import { refreshProviders, upsertThread, useAppInfo, useProject, useProjects, useProviders, useProvidersStore, useSettings } from "@/stores";
import {
  buildRows,
  APP_KINDS,
  DEFAULT_DESCRIPTION,
  effortLabel,
  HELPERS_AT_ONCE,
  MODEL_CHOICES,
  PLAN_LIMIT,
  planLimitText,
  SLOW_AT,
  slowAtText,
  suggestTeam,
  teamFromRows,
  withChange,
  withPreset,
  type TeamRow,
} from "./model";

const DEFAULT = "__default__";
const OFF = "__off__";
/** "What it is": the orchestrator finds out. */
const WORK_IT_OUT = "__auto__";
/** "Fixed by": whoever is first on the team. */
const FIRST_HELPER = "__first__";
/** "Everyday work is read by": the app picks. */
const AUTOMATIC = "__auto__";
const NO_TEAM: Helper[] = [];

/** Of an agent's models that are not on the team, how many are listed before "Show N more models". */
const MODELS_SHOWN = 4;

/** A field inside a card: sunk a little, without a shadow. */
const inset = "bg-subtle shadow-none";

const PRESET_SEGMENTS: { value: UsagePreset; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "balanced", label: "Balanced" },
  { value: "all_out", label: "All out" },
  { value: "custom", label: "Custom" },
];

/** The models of an agent that can be picked by name ("default" is the agent's own pick). */
const namedModels = (p: ProviderInfo | undefined) => (p?.models ?? []).filter((m) => m.id !== "default");

/** The thinking levels an agent's model takes; for "its default", those of the model it defaults to. */
const NOTIFY_OPTIONS: { value: NotifyLevel; label: string; description: string }[] = [
  { value: "all", label: "Everything", description: "When a chat finishes, fails or waits for you" },
  { value: "needs_you", label: "Only what needs me", description: "When something waits for you or has failed" },
  { value: "off", label: "Nothing", description: "No notifications from this project" },
];

/** The lines of the team table that are always shown: the ticked ones, and each agent's first few others. */
function linesListed(rows: TeamRow[]): Set<string> {
  const keys = new Set<string>();
  const others = new Map<string, number>();
  for (const r of rows) {
    const n = others.get(r.providerId) ?? 0;
    if (r.checked) keys.add(r.key);
    else if (n < MODELS_SHOWN) {
      keys.add(r.key);
      others.set(r.providerId, n + 1);
    }
  }
  return keys;
}

function effortsOf(p: ProviderInfo | undefined, model: string): Effort[] {
  const m = model === DEFAULT ? p?.models.find((x) => x.is_default) : p?.models.find((x) => x.id === model);
  return m?.efforts ?? [];
}

/**
 * A project's setup: who the orchestrator is, the project's memory, the team it may hand work
 * to, how hard to push the subscriptions, and the check before a merge. Shown once when a
 * project is added, and again whenever the person wants to change any of it.
 */
export function ProjectSetupPage({ projectId }: { projectId: string }) {
  const project = useProject(projectId);
  const { status } = useProjects();
  const providers = useProviders();
  // An agent's models are learned the first time the app meets it, a few seconds after it
  // is first looked at: look again once so the list fills in without being asked.
  const unlisted = providers.some((p) => p.installed && p.models.length === 0);
  useEffect(() => {
    if (!unlisted) return;
    const timers = [1500, 9000].map((ms) => window.setTimeout(() => void refreshProviders().catch(() => {}), ms));
    return () => timers.forEach((t) => window.clearTimeout(t));
    // Once for each visit to the page, not every time the list changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const providersStatus = useProvidersStore((s) => s.status);
  const settings = useSettings();

  if (!project) {
    if (status === "ready") return <ErrorState title="This project is not here" message="It may have been removed." onRetry={() => navigate({ name: "home" })} />;
    return <Loading />;
  }
  if (!settings || (providersStatus !== "ready" && providersStatus !== "error")) return <Loading />;
  return <SetupForm key={project.id} project={project} providers={providers} settings={settings} />;
}

function Loading() {
  return (
    <div className="flex h-full items-center justify-center gap-2 text-sm text-fg-subtle">
      <Spinner size="sm" label="Loading the project" />
      Loading the project…
    </div>
  );
}

function SetupForm({ project, providers, settings }: { project: Project; providers: ProviderInfo[]; settings: Settings }) {
  const info = useAppInfo();
  const setup = project.setup;
  const installed = providers.filter((p) => p.installed);

  const [providerId, setProviderId] = useState(
    () => project.default_provider ?? settings.default_provider ?? installed.find((p) => p.capabilities.team_lead)?.id ?? "",
  );
  const [model, setModel] = useState(project.default_model ?? DEFAULT);
  const [effort, setEffort] = useState<string>(setup.orchestrator_effort ?? DEFAULT);
  const [plans, setPlans] = useState<PlansMode>(setup.plans);
  const [memoryProvider, setMemoryProvider] = useState(setup.memory?.provider_id ?? OFF);
  const [memoryModel, setMemoryModel] = useState(setup.memory?.model ?? DEFAULT);
  // A project that has not been set up yet: the page asks for as little as it can.
  const fresh = !setup.done;
  const [more, setMore] = useState(!fresh);
  const suggest = fresh && project.team.length === 0 && (settings.team ?? NO_TEAM).length === 0;
  const tableOf = (leader: string) => {
    const all = buildRows(providers, project.team);
    return suggest ? suggestTeam(all, providers, leader) : all;
  };
  const [rows, setRows] = useState<TeamRow[]>(() => tableOf(providerId));
  // The lines always listed: those on the team when the page opened, and each agent's first few others.
  const [listed, setListed] = useState<Set<string>>(() => linesListed(rows));
  // Until the person changes the team it follows what is known: an agent's models are learned
  // a little after the page opens, and another orchestrator suggests another team.
  const [teamTouched, setTeamTouched] = useState(false);
  useEffect(() => {
    if (teamTouched) return;
    const next = tableOf(providerId);
    setRows(next);
    setListed(linesListed(next));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providers, providerId, teamTouched]);
  // The agents whose every model is listed.
  const [allModels, setAllModels] = useState<Record<string, boolean>>({});
  const [usage, setUsage] = useState<UsagePolicy>(setup.usage);
  const [check, setCheck] = useState(setup.check_command ?? "");
  const [run, setRun] = useState(setup.run_command ?? "");
  const [appKind, setAppKind] = useState<AppKind | null>(setup.app_kind ?? null);
  const [loads, setLoads] = useState<HelperLoads>(setup.helper_loads);
  const [reviewer, setReviewer] = useState<AgentChoice | null>(setup.reviewer ?? null);
  const [notify, setNotify] = useState<NotifyLevel>(setup.notify ?? "all");
  const [issues, setIssues] = useState<IssuesSetup>(() => setup.issues ?? DEFAULT_ISSUES);
  const setIssue = (patch: Partial<IssuesSetup>) => setIssues((i) => ({ ...i, ...patch }));
  const [busy, setBusy] = useState(false);
  const [initing, setIniting] = useState(false);
  const makeRepo = async () => {
    setIniting(true);
    setError(null);
    try {
      await call("git.init", { workspace: { kind: "project", project_id: project.id } });
      await loadProjects();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setIniting(false);
    }
  };
  const [error, setError] = useState<string | null>(null);

  const orchestrator = providers.find((p) => p.id === providerId);
  const orchestratorModels = namedModels(orchestrator);
  const orchestratorModel = model !== DEFAULT && orchestratorModels.some((m) => m.id === model) ? model : DEFAULT;
  const efforts = effortsOf(orchestrator, orchestratorModel);
  const orchestratorEffort = effort !== DEFAULT && efforts.includes(effort as Effort) ? (effort as Effort) : null;

  const memoryAgent = memoryProvider === OFF ? undefined : providers.find((p) => p.id === memoryProvider);
  const memoryModels = namedModels(memoryAgent);
  const memoryModelValue = memoryModel !== DEFAULT && memoryModels.some((m) => m.id === memoryModel) ? memoryModel : DEFAULT;

  const globalTeam = settings.team ?? NO_TEAM;
  const mine = new Set(rows.filter((r) => r.checked && r.was).map((r) => r.was!.name));
  const everywhere = globalTeam.filter((h) => !mine.has(h.name));
  const notInstalled = providers.filter((p) => !p.installed);
  // Who can be asked to fix: the team as it would be saved now.
  const fixers = mergeTeam(
    globalTeam,
    teamFromRows(
      rows,
      globalTeam.map((h) => h.name),
    ),
  ).map((h) => h.name);
  const fixerOptions: SelectOption[] = [
    { value: FIRST_HELPER, label: "The first helper" },
    ...fixers.map((name) => ({ value: name, label: name })),
    // One chosen before and no longer on the team stays visible instead of vanishing.
    ...(issues.fixer && !fixers.includes(issues.fixer) ? [{ value: issues.fixer, label: `${issues.fixer} (not on the team)` }] : []),
  ];

  // Who can read everyday work: every model of every agent that is here.
  const readerKey = (r: AgentChoice) => `${r.provider_id}:${r.model ?? DEFAULT}`;
  const readers: { choice: AgentChoice; label: string }[] = installed.flatMap((p) =>
    [{ id: null as string | null, name: "Its default model" }, ...namedModels(p)].map((m) => ({ choice: { provider_id: p.id, model: m.id }, label: `${p.name} · ${m.name}` })),
  );
  if (reviewer && !readers.some((r) => readerKey(r.choice) === readerKey(reviewer))) readers.push({ choice: reviewer, label: `${reviewer.model ?? reviewer.provider_id} (not available)` });

  const agentOptions: SelectOption[] = installed.map((p) =>
    p.capabilities.team_lead ? { value: p.id, label: p.name } : { value: p.id, label: p.name, description: "Can't lead a team yet", disabled: true },
  );
  const modelOptionsOf = (models: ReturnType<typeof namedModels>): SelectOption[] => [{ value: DEFAULT, label: "Its default" }, ...models.map((m) => ({ value: m.id, label: m.name }))];

  // The team table, agent by agent: the lines shown, and how many more the agent has.
  const groups: { providerId: string; shown: TeamRow[]; more: number }[] = [];
  for (const r of rows) {
    let g = groups.at(-1);
    if (!g || g.providerId !== r.providerId) groups.push((g = { providerId: r.providerId, shown: [], more: 0 }));
    if (allModels[r.providerId] || listed.has(r.key) || r.checked) g.shown.push(r);
    else g.more++;
  }

  const setRow = (key: string, patch: Partial<TeamRow>) => {
    setTeamTouched(true);
    setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };

  const save = async () => {
    if (busy) return;
    if (!orchestrator) {
      setError("Choose an agent for the orchestrator.");
      return;
    }
    if (!orchestrator.capabilities.team_lead) {
      setError(`${orchestrator.name} can't lead a team yet. Choose another agent for the orchestrator.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await call("projects.update", {
        project_id: project.id,
        default_provider: orchestrator.id,
        default_model: orchestratorModel === DEFAULT ? null : orchestratorModel,
        team: teamFromRows(
          rows,
          globalTeam.map((h) => h.name),
        ),
        setup: {
          // The engine keeps the Main thread itself; it is sent back as it was read.
          ...setup,
          orchestrator_effort: orchestratorEffort,
          memory: memoryAgent ? { provider_id: memoryAgent.id, model: memoryModelValue === DEFAULT ? null : memoryModelValue } : null,
          usage,
          check_command: check.trim() || null,
          app_kind: appKind,
          run_command: appKind === "library" ? null : run.trim() || null,
          helper_loads: loads,
          reviewer,
          notify,
          plans,
          done: true,
          issues: {
            ...issues,
            label: issues.label.trim() || DEFAULT_ISSUES.label,
            logs: issues.logs.map((l) => l.trim()).filter(Boolean),
            // When the person was last told of ready fixes is the engine's to keep.
            last_digest_at: setup.issues?.last_digest_at ?? null,
          },
        },
      });
      const main = await call("projects.main", { project_id: project.id });
      upsertThread(main);
      navigate({ name: "thread", threadId: main.id });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  const memoryCard = (
    <Card title="Project memory" hint="Keeps one shared map of the code, so the team does not re-read the project for every task.">
      <div className="grid grid-cols-1 gap-2">
        <Field label="Agent">
          <Select
            aria-label="Memory agent"
            className={inset}
            value={memoryProvider}
            onChange={(v) => {
              setMemoryProvider(v);
              setMemoryModel(DEFAULT);
            }}
            options={[
              { value: OFF, label: "Off" },
              ...installed.map((p) => ({ value: p.id, label: p.name })),
              // One set before and no longer installed stays visible instead of vanishing.
              ...(memoryAgent && !memoryAgent.installed ? [{ value: memoryAgent.id, label: `${memoryAgent.name} (not installed)` }] : []),
            ]}
          />
        </Field>
        <Field label="Model">
          <Select aria-label="Memory model" className={inset} value={memoryModelValue} onChange={setMemoryModel} options={modelOptionsOf(memoryModels)} disabled={!memoryAgent} />
        </Field>
      </div>
      {!memoryAgent ? <p className="mt-2 text-sm text-fg-subtle">Off: no written notes, only what the app reads from the code itself. A small, cheap model is enough for this.</p> : null}
      {project.setup?.done ? <MapCard projectId={project.id} className="mt-3 border-t border-border pt-3" /> : null}
    </Card>
  );

  const kindInfo = APP_KINDS.find((k) => k.value === appKind) ?? { line: "It reads the project, or asks you when there is nothing to read yet.", example: "npm run dev -- --port {port}" };
  const found = fresh && !!setup.run_command && run === setup.run_command;
  const runCard = (
    <Card title="The app you are building" aside="Optional" hint="The orchestrator starts it for you to try. Each helper starts a copy of its own to test, which disturbs neither yours nor another helper's.">
      <Field label="What it is" hint={kindInfo.line}>
        <Select
          aria-label="What it is"
          className={inset}
          value={appKind ?? WORK_IT_OUT}
          onChange={(v) => setAppKind(v === WORK_IT_OUT ? null : (v as AppKind))}
          options={[{ value: WORK_IT_OUT, label: "Let the orchestrator work it out" }, ...APP_KINDS.map((k) => ({ value: k.value, label: k.label }))]}
        />
      </Field>
      {appKind === "library" ? null : (
        <Field
          className="mt-2"
          label="Start command"
          htmlFor="setup-run"
          hint={
            <>
              {found ? "Found in the project's files. " : run.trim() ? null : "Leave it empty if you don't know: the orchestrator works it out, tries it, and keeps it here. "}
              Agents may run it without asking you.
              {appKind === "cli" ? null : (
                <>
                  {" "}
                  <code className="font-mono">{"{port}"}</code> stands for a free port and <code className="font-mono">{"{data}"}</code> for a data folder, different for each copy.
                </>
              )}
            </>
          }
        >
          <Input id="setup-run" className={cn("font-mono", inset)} placeholder={kindInfo.example} spellCheck={false} autoComplete="off" value={run} onChange={(e) => setRun(e.target.value)} />
        </Field>
      )}
    </Card>
  );

  const checkCard = (
    <Card title="Check before merge" aside="Optional">
      <Field label="Command" htmlFor="setup-check" hint={
          <>
            {fresh && setup.check_command ? "Found in the project's files. " : null}
            Says whether work is sound, such as npm test. The app runs it on a helper's work before it is merged, and agents may run it without asking you.
          </>
        }>
        <Input id="setup-check" className={cn("font-mono", inset)} placeholder="npm test" spellCheck={false} autoComplete="off" value={check} onChange={(e) => setCheck(e.target.value)} />
      </Field>
    </Card>
  );

  return (
    <div className="h-full overflow-y-auto bg-canvas">
      <form
        aria-label="Project setup"
        className="mx-auto flex w-full max-w-[720px] flex-col gap-2.5 px-6 py-8"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <header className="mb-1.5">
          <div className="flex items-center gap-2">
            <span aria-hidden className="size-2.5 shrink-0 rounded-xs bg-accent" />
            <h1 className="min-w-0 truncate text-lg font-medium text-fg">{setup.done ? `Set up ${project.name}` : "New project"}</h1>
          </div>
          <p className="mt-0.5 break-all font-mono text-sm text-fg-subtle">{tildePath(project.path, info?.home_dir)}</p>
        </header>

        {project.exists && !project.is_git ? (
          <div role="note" aria-label="Not a git repository" className="flex flex-wrap items-center gap-3 rounded-lg border border-warning-border bg-warning-soft px-3.5 py-2.5">
            <p className="min-w-[14rem] flex-1 text-sm text-warning-text">
              This folder is not a git repository. Helpers work in copies of the project and their work is merged back, which needs git. Without it they all change
              the same folder, and nothing can be rewound to an earlier commit.
            </p>
            <Button loading={initing} onClick={() => void makeRepo()}>
              Make it a git repository
            </Button>
          </div>
        ) : null}

        <div className={cn("grid grid-cols-1 gap-2.5", !fresh && "md:grid-cols-2")}>
          <Card title="Orchestrator" hint="The one you talk to. It plans, hands out the work and checks it, and does only quick things itself.">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Agent" className="col-span-2">
                <Select
                  aria-label="Orchestrator agent"
                  className={inset}
                  value={providerId || undefined}
                  onChange={(v) => {
                    setProviderId(v);
                    setModel(DEFAULT);
                    setEffort(DEFAULT);
                    setError(null);
                  }}
                  options={agentOptions}
                  placeholder="Choose an agent…"
                />
              </Field>
              <Field label="Model" className="min-w-0">
                <Select
                  aria-label="Orchestrator model"
                  className={inset}
                  value={orchestratorModel}
                  onChange={(v) => {
                    setModel(v);
                    if (effort !== DEFAULT && !effortsOf(orchestrator, v).includes(effort as Effort)) setEffort(DEFAULT);
                  }}
                  options={modelOptionsOf(orchestratorModels)}
                  disabled={!orchestrator}
                />
              </Field>
              <Field label="Effort" className="min-w-0">
                <Select
                  aria-label="Orchestrator effort"
                  className={inset}
                  value={orchestratorEffort ?? DEFAULT}
                  onChange={setEffort}
                  options={[{ value: DEFAULT, label: "Default" }, ...efforts.map((e) => ({ value: e, label: effortLabel(e) }))]}
                  disabled={!orchestrator || efforts.length === 0}
                />
              </Field>
            </div>
            {installed.length === 0 ? <p className="mt-2 text-sm text-warning-text">No agent is installed on this computer yet. Install one, then come back here.</p> : null}
            {orchestrator && !orchestrator.capabilities.team_lead ? (
              <p className="mt-2 text-sm text-warning-text">{orchestrator.name} can't lead a team yet. Choose another agent.</p>
            ) : null}
            <Field label="Plans" hint={PLANS_INFO[plans].line} className="mt-2">
              <SegmentedControl tone="accent" aria-label="Plans" value={plans} onChange={setPlans} segments={PLANS_ORDER.map((m) => ({ value: m, label: PLANS_INFO[m].label }))} />
            </Field>
          </Card>

          {fresh ? null : memoryCard}
        </div>

        {runCard}

        <Card title="Team" aside="Models the orchestrator may hand work to">
          <div className="overflow-x-auto">
            <table aria-label="Team" className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-left text-sm text-fg-muted">
                  <th scope="col" className="w-6 pb-1.5 font-normal">
                    <span className="sr-only">On the team</span>
                  </th>
                  <th scope="col" className="pb-1.5 pr-2 font-normal">
                    Model
                  </th>
                  <th scope="col" className="px-2 pb-1.5 font-normal">
                    Best at
                  </th>
                  <th scope="col" className="w-28 pb-1.5 text-right font-normal">
                    Effort up to
                  </th>
                </tr>
              </thead>
              <tbody>
                {groups.flatMap((g) => [
                  ...g.shown.map((r) => (
                    <tr key={r.key} className="border-t border-border">
                      <td className={teamCell}>
                        <Checkbox aria-label={`${r.label} on the team`} checked={r.checked} onChange={(c) => setRow(r.key, { checked: c })} />
                      </td>
                      <td className={cn(teamCell, "pr-2")}>
                        <span className={r.trouble ? "text-fg-subtle" : r.checked ? "text-fg" : "text-fg-muted"}>{r.label}</span>
                        {r.was && r.checked ? <span className="ml-2 font-mono text-xs text-fg-subtle">{r.was.name}</span> : null}
                        {r.trouble ? <span className="ml-2 text-xs text-warning-text">{r.trouble}</span> : null}
                      </td>
                      <td className={cn(teamCell, "px-2")}>
                        <Input
                          size="sm"
                          aria-label={`${r.label} is best at`}
                          className="-ml-2 border-transparent bg-transparent text-sm text-fg-muted shadow-none hover:border-border focus-visible:bg-surface focus-visible:text-fg"
                          placeholder={DEFAULT_DESCRIPTION}
                          value={r.description}
                          onChange={(e) => setRow(r.key, { description: e.target.value })}
                          disabled={!r.checked}
                          autoComplete="off"
                        />
                      </td>
                      <td className={cn(teamCell, "text-right")}>
                        <Select
                          size="sm"
                          className="h-5 rounded-full bg-subtle pl-2.5 pr-1.5 shadow-none"
                          aria-label={`${r.label} effort up to`}
                          value={r.effort ?? DEFAULT}
                          onChange={(v) => setRow(r.key, { effort: v === DEFAULT ? null : (v as Effort) })}
                          options={[{ value: DEFAULT, label: "Default" }, ...r.efforts.map((e) => ({ value: e as string, label: effortLabel(e) }))]}
                          disabled={!r.checked || r.efforts.length === 0}
                        />
                      </td>
                    </tr>
                  )),
                  g.more > 0 ? (
                    <tr key={`more:${g.providerId}`} className="border-t border-border">
                      <td className={teamCell} />
                      <td colSpan={3} className={teamCell}>
                        <button
                          type="button"
                          onClick={() => setAllModels((m) => ({ ...m, [g.providerId]: true }))}
                          className="rounded-sm text-sm text-fg-subtle hover:text-fg focus-ring"
                        >
                          Show {g.more} more {g.more === 1 ? "model" : "models"}
                          <span className="sr-only"> of {providers.find((p) => p.id === g.providerId)?.name ?? g.providerId}</span>
                        </button>
                      </td>
                    </tr>
                  ) : null,
                ])}
                {everywhere.map((h) => {
                  const p = providers.find((x) => x.id === h.provider_id);
                  const m = p?.models.find((x) => x.id === h.model)?.name ?? h.model ?? "Its default model";
                  const label = `${p?.name ?? h.provider_id} · ${m}`;
                  return (
                    <tr key={`all:${h.name}`} className="border-t border-border">
                      <td className={teamCell}>
                        <Checkbox aria-label={`${label} on the team, in every project`} checked disabled onChange={() => {}} />
                      </td>
                      <td className={cn(teamCell, "pr-2")}>
                        <span className="text-fg">{label}</span>
                        <span className="ml-2 font-mono text-xs text-fg-subtle">{h.name}</span>
                        <span className="ml-2 text-xs text-fg-subtle">Every project</span>
                      </td>
                      <td className={cn(teamCell, "px-2 text-fg-muted")}>{h.description}</td>
                      <td className={cn(teamCell, "text-right text-xs text-fg-muted")}>{h.effort ? effortLabel(h.effort) : "Default"}</td>
                    </tr>
                  );
                })}
                {notInstalled.length ? (
                  <tr aria-disabled className="border-t border-border">
                    <td className={teamCell} />
                    <td colSpan={3} className={cn(teamCell, "text-fg-subtle")}>
                      Not installed: {notInstalled.map((p) => p.name).join(", ")}
                    </td>
                  </tr>
                ) : null}
                {rows.length === 0 && everywhere.length === 0 && notInstalled.length === 0 ? (
                  <tr className="border-t border-border">
                    <td colSpan={4} className={cn(teamCell, "text-fg-subtle")}>
                      No agent was found on this computer.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <p className="mt-1.5 border-t border-border pt-2 text-sm text-fg-subtle">
            Each helper uses its agent's own sign-in and plan, and works in its own copy of the project. Helpers marked Every project come from the settings.
          </p>
        </Card>

        {fresh ? (
          <>
            {checkCard}
            <button
              type="button"
              aria-expanded={more}
              onClick={() => setMore((m) => !m)}
              className="flex items-start gap-2 rounded-lg px-3.5 py-2.5 text-left hover:bg-hover focus-ring"
            >
              {more ? <ChevronDown aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-subtle" /> : <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-subtle" />}
              <span className="min-w-0">
                <span className="block text-base text-fg">More settings</span>
                <span className="block text-sm text-fg-muted">
                  Limits, memory, reference files, skills, notifications and more. All of it works as it is, and you can change it at any time.
                </span>
              </span>
            </button>
          </>
        ) : null}

        {more ? (
          <>
            {fresh ? memoryCard : null}
            <Card title="How hard to push your subscriptions">
              <SegmentedControl tone="accent" aria-label="Limits" value={usage.preset} onChange={(p) => setUsage((u) => withPreset(u, p))} segments={PRESET_SEGMENTS} />
              <p className="mb-1 mt-2 text-sm text-fg-muted">A preset fills in the numbers below. Change any of them and it becomes Custom.</p>
              <SettingRow label="Helpers at once" hint="Up to 50. Each one is a running program on this computer.">
                <Stepper label="Helpers at once" value={usage.helpers_at_once} min={HELPERS_AT_ONCE.min} max={HELPERS_AT_ONCE.max} onChange={(n) => setUsage((u) => withChange(u, { helpers_at_once: n }))} />
              </SettingRow>
              <SettingRow label="Model choice" hint="How readily the orchestrator reaches for the expensive ones">
                <Select
                  aria-label="Model choice"
                  className={cn("w-48", inset)}
                  value={usage.model_choice}
                  onChange={(v) => setUsage((u) => withChange(u, { model_choice: v }))}
                  options={MODEL_CHOICES}
                />
              </SettingRow>
              <SettingRow label="Slow down when a subscription is" hint="Moves work to other models, then pauses and tells you">
                <Stepper
                  label="Hold work back at, percent"
                  shown={{ label: "Hold work back at", text: slowAtText(usage.slow_at_percent) }}
                  value={usage.slow_at_percent}
                  min={SLOW_AT.min}
                  max={SLOW_AT.max}
                  onChange={(n) => setUsage((u) => withChange(u, { slow_at_percent: n }))}
                />
              </SettingRow>
              <SettingRow label="Most one plan may use" hint="When a plan has used this much of a subscription's week it stops handing out work and asks you. Anything else you do with that subscription while the team works counts too." last>
                <Stepper
                  label="Most one plan may use, percent of a week"
                  shown={{ label: "Most one plan may use", text: planLimitText(usage.plan_limit_percent ?? 0) }}
                  value={usage.plan_limit_percent ?? 0}
                  min={PLAN_LIMIT.min}
                  max={PLAN_LIMIT.max}
                  onChange={(n) => setUsage((u) => ({ ...u, plan_limit_percent: n || null }))}
                />
              </SettingRow>
            </Card>

            <Card title="Reviews" hint="Finished work is checked and read before it is merged, by how much is at stake. Security, sign-in, data and money are always read on the orchestrator's own model.">
              <SettingRow label="Everyday work is read by" hint="Automatic picks Sonnet when the orchestrator runs on Claude, and otherwise the orchestrator's model thinking less" last>
                <Select
                  aria-label="Everyday work is read by"
                  className={cn("w-56", inset)}
                  value={reviewer ? readerKey(reviewer) : AUTOMATIC}
                  onChange={(v) => setReviewer(readers.find((r) => readerKey(r.choice) === v)?.choice ?? null)}
                  options={[{ value: AUTOMATIC, label: "Automatic" }, ...readers.map((r) => ({ value: readerKey(r.choice), label: r.label }))]}
                />
              </SettingRow>
            </Card>

            <Card title="What Claude helpers start with" hint="Each of these is read again with every step a helper takes, used or not, so helpers go without. Turn on what this project's work needs. The project's own connectors and skills, below, always work.">
              <SettingRow label="Your plugins" hint="The ones you turned on for all your work in Claude Code">
                <Switch aria-label="Helpers get your plugins" checked={loads.plugins} onChange={(plugins) => setLoads((l) => ({ ...l, plugins }))} />
              </SettingRow>
              <SettingRow label="Your account's connectors" hint="Gmail, Drive and others connected at claude.ai">
                <Switch aria-label="Helpers get your account's connectors" checked={loads.connectors} onChange={(connectors) => setLoads((l) => ({ ...l, connectors }))} />
              </SettingRow>
              <SettingRow label="What each skill is for" hint="Off: helpers see the names of your skills only, and can still use them" last>
                <Switch aria-label="Helpers see what each skill is for" checked={loads.skills} onChange={(skills) => setLoads((l) => ({ ...l, skills }))} />
              </SettingRow>
            </Card>

            {fresh ? null : checkCard}

            <Card title="How you want things done" aside="Given to every helper with each task" hint="Lasting wishes about how the work is done. The orchestrator adds to these when you tell it something in the chat.">
              <Preferences projectId={project.id} />
            </Card>

            <Card title="Reference files" aside="Optional" hint="A shelf of files and folders the whole team can read: specs, designs, notes. They stay where they are.">
              <Shelf projectId={project.id} />
            </Card>

            <Card title="Playbooks" aside="Optional" hint="Ways of working for jobs that come up again, followed by any helper on any agent.">
              <Playbooks projectId={project.id} />
            </Card>

            <Card title="Skills" aside="Found on this computer" hint="Ready-made instructions you already keep for an agent. The app gives them to every helper, whichever agent it runs on.">
              <Skills projectId={project.id} />
            </Card>

            <Card title="Connectors" aside="Optional" hint="Tools from outside the project, for every helper whichever agent it runs on.">
              <Connectors projectId={project.id} />
            </Card>

            <Card title="Notifications">
              <SettingRow label="Tell me about this project" hint="While the window is in the background. Notifications as a whole are turned on or off in the settings." last>
                <Select aria-label="Notifications for this project" className={cn("w-56", inset)} value={notify} onChange={setNotify} options={NOTIFY_OPTIONS} />
              </SettingRow>
            </Card>

            <Card title="Issues and fixes" aside="Optional" hint="Faults reported against the project, from GitHub issues and its log files. A fix is made in its own worktree and waits for you to merge it.">
              <SettingRow label="Collect reported faults and propose fixes" last={!issues.enabled}>
                <Switch aria-label="Collect reported faults and propose fixes" checked={issues.enabled} onChange={(enabled) => setIssue({ enabled })} />
              </SettingRow>
              {issues.enabled ? (
                <>
                  <div className="border-t border-border py-2">
                    <SegmentedControl tone="accent" aria-label="How fixes start" value={issues.mode} onChange={(mode) => setIssue({ mode })} segments={MODE_SEGMENTS} />
                    <p className="mt-2 text-sm text-fg-muted">{modeExplanation(issues.mode, issues.daily_cap)}</p>
                  </div>
                  <SettingRow label="Read this project's GitHub issues" hint="Through your own GitHub CLI. Reports the app makes itself carry the label below.">
                    <Switch aria-label="Read this project's GitHub issues" checked={issues.github} onChange={(github) => setIssue({ github })} />
                  </SettingRow>
                  <SettingRow label="Label for the app's own reports">
                    <Input
                      aria-label="Label for the app's own reports"
                      className={cn("w-48 font-mono", inset)}
                      placeholder={DEFAULT_ISSUES.label}
                      spellCheck={false}
                      autoComplete="off"
                      value={issues.label}
                      onChange={(e) => setIssue({ label: e.target.value })}
                    />
                  </SettingRow>
                  <div className="border-t border-border py-2">
                    <div className="text-base text-fg">Log files to watch</div>
                    <div className="text-sm text-fg-muted">Paths in the project's folder, or full paths. New errors in them become issues.</div>
                    {issues.logs.length ? (
                      <ul aria-label="Log files to watch" className="mt-2 flex flex-col gap-1.5">
                        {issues.logs.map((path, i) => (
                          <li key={i} className="flex items-center gap-1.5">
                            <Input
                              aria-label={`Log file ${i + 1}`}
                              className={cn("min-w-0 flex-1 font-mono", inset)}
                              placeholder="logs/app.log"
                              spellCheck={false}
                              autoComplete="off"
                              value={path}
                              onChange={(e) => setIssue({ logs: issues.logs.map((l, n) => (n === i ? e.target.value : l)) })}
                            />
                            <IconButton size="sm" label={`Remove log file ${i + 1}`} icon={<X />} onClick={() => setIssue({ logs: issues.logs.filter((_, n) => n !== i) })} />
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    <Button size="sm" className="mt-2" icon={<Plus />} onClick={() => setIssue({ logs: [...issues.logs, ""] })}>
                      Add a log file
                    </Button>
                  </div>
                  <SettingRow label="Fixed by" hint="The helper that makes the fixes">
                    <Select
                      aria-label="Fixed by"
                      className={cn("w-48", inset)}
                      value={issues.fixer ?? FIRST_HELPER}
                      onChange={(v) => setIssue({ fixer: v === FIRST_HELPER ? null : v })}
                      options={fixerOptions}
                    />
                  </SettingRow>
                  <SettingRow label="Fixes a day" hint="The most fixes started in a day, up to 50">
                    <Stepper label="Fixes a day" value={issues.daily_cap} min={FIXES_A_DAY.min} max={FIXES_A_DAY.max} onChange={(n) => setIssue({ daily_cap: n })} />
                  </SettingRow>
                  <SettingRow label="Tell me about ready fixes every" hint="The orchestrator says so in the Main chat, no more often than this">
                    <Stepper
                      label="Tell me about ready fixes every, hours"
                      shown={{ label: "Tell me about ready fixes every", text: plural(issues.digest_hours, "hour") }}
                      value={issues.digest_hours}
                      min={DIGEST_HOURS.min}
                      max={DIGEST_HOURS.max}
                      onChange={(n) => setIssue({ digest_hours: n })}
                    />
                  </SettingRow>
                  <SettingRow label="Close the GitHub issue when its fix is merged" last>
                    <Switch aria-label="Close the GitHub issue when its fix is merged" checked={issues.close_on_merge} onChange={(close_on_merge) => setIssue({ close_on_merge })} />
                  </SettingRow>
                </>
              ) : null}
            </Card>

            <Card title="Your subscriptions right now" aside="The orchestrator sees this before it hands out work">
              <UsageMeters holdPercent={usage.slow_at_percent} className="-mb-2 border-t border-border" />
            </Card>
          </>
        ) : null}

        <footer className="flex flex-col gap-2 pb-6 pt-1.5">
          {error ? (
            <p role="alert" className="text-sm text-danger-text">
              {error}
            </p>
          ) : null}
          <div className="flex items-center gap-3">
            <p className="flex-1 text-sm text-fg-muted">You can change all of this later in the project.</p>
            <Button type="submit" variant="primary" size="lg" loading={busy}>
              {setup.done ? "Save" : "Start project"}
            </Button>
          </div>
        </footer>
      </form>
    </div>
  );
}

/** A cell of the team table: a thin row. */
const teamCell = "py-[7px] align-middle";

function Card({ title, hint, aside, children }: { title: string; hint?: ReactNode; /** A muted line at the right of the title. */ aside?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="min-w-0 rounded-lg border border-border bg-surface p-3.5">
      <div className="mb-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <h2 id={id} className="text-base font-medium text-fg">
            {title}
          </h2>
          {aside ? <p className="text-sm text-fg-muted">{aside}</p> : null}
        </div>
        {hint ? <p className="text-sm text-fg-muted">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

function SettingRow({ label, hint, last, children }: { label: string; hint?: string; last?: boolean; children: ReactNode }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border py-2", last && "-mb-2")}>
      <div className="min-w-[14rem] flex-1">
        <div className="text-base text-fg">{label}</div>
        {hint ? <div className="text-sm text-fg-muted">{hint}</div> : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

const stepButton =
  "flex w-7 shrink-0 items-center justify-center bg-subtle text-fg-muted hover:text-fg focus-ring focus-visible:-outline-offset-2 disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-3.5";
const stepField =
  "h-full bg-surface text-center text-sm font-medium tabular-nums text-fg focus-visible:outline-none " +
  "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none";

/**
 * A whole number between two bounds, in one bordered group: type it, or step it by one. With
 * `shown`, the group reads as those words ("80% used") until the number is being typed.
 */
function Stepper({ label, shown, value, min, max, onChange }: { label: string; shown?: { label: string; text: string }; value: number; min: number; max: number; onChange: (n: number) => void }) {
  // What is being typed, while it is not (yet) a number in range.
  const [draft, setDraft] = useState<string | null>(null);
  const set = (n: number) => {
    setDraft(null);
    const next = Math.max(min, Math.min(max, Math.round(n)));
    if (next !== value) onChange(next);
  };
  return (
    <div className="inline-flex h-7 items-stretch overflow-hidden rounded-md border border-border bg-surface has-[input:focus-visible]:border-accent-border">
      <button type="button" aria-label={`Lower: ${label}`} className={stepButton} disabled={value <= min} onClick={() => set(value - 1)}>
        <Minus aria-hidden />
      </button>
      <div className={cn("relative flex items-center justify-center border-x border-border", shown ? "min-w-[4.75rem] px-2" : "w-10")}>
        <input
          type="number"
          inputMode="numeric"
          aria-label={label}
          className={cn(stepField, "peer", shown ? "absolute inset-0 w-full opacity-0 focus:opacity-100" : "w-full")}
          min={min}
          max={max}
          step={1}
          value={draft ?? String(value)}
          onChange={(e) => {
            const text = e.target.value;
            const n = Number(text);
            if (text.trim() !== "" && Number.isInteger(n) && n >= min && n <= max) set(n);
            else setDraft(text);
          }}
          onBlur={() => setDraft(null)}
        />
        {shown ? (
          <output aria-label={shown.label} className="whitespace-nowrap text-sm font-medium tabular-nums text-fg peer-focus:invisible">
            {shown.text}
          </output>
        ) : null}
      </div>
      <button type="button" aria-label={`Raise: ${label}`} className={stepButton} disabled={value >= max} onClick={() => set(value + 1)}>
        <Plus aria-hidden />
      </button>
    </div>
  );
}
