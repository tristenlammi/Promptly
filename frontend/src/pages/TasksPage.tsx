import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  CalendarClock,
  Check,
  Copy,
  History,
  LayoutGrid,
  Globe,
  KeyRound,
  MoreVertical,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
} from "lucide-react";

import {
  useCreateTask,
  useDeleteTask,
  useDuplicateTask,
  useRunTask,
  useTasks,
  useUpdateTask,
} from "@/hooks/useTasks";
import { useAvailableModels } from "@/hooks/useProviders";
import { tasksApi, type Task } from "@/api/tasks";
import { TaskFormModal, type TaskStarter } from "@/components/tasks/TaskFormModal";
import { CommandEditorModal } from "@/components/commands/CommandEditorModal";
import { CommandList } from "@/components/commands/CommandList";
import {
  duplicatePhrases,
  filterByType,
  useCommandHistory,
  useCommands,
} from "@/hooks/useCommands";
import type { Command, CommandActionType } from "@/api/commands";
import { useIsMobile } from "@/hooks/useIsMobile";
import { CredentialsModal } from "@/components/tasks/CredentialsModal";
import { RunStatusChip, relativeTime } from "@/components/tasks/RunStatusChip";
import { TopNav } from "@/components/layout/TopNav";
import { Button } from "@/components/shared/Button";
import { EmptyState } from "@/components/shared/EmptyState";
import { Skeleton } from "@/components/shared/Skeleton";
import { confirm } from "@/components/shared/ConfirmDialog";
import { toast } from "@/store/toastStore";
import { cn } from "@/utils/cn";
import { useCanUseAutomations } from "@/hooks/useCanUseAutomations";

type Tab = "prompts" | "commands" | "scheduled" | "history";

/** The three tabs are filtered views of ONE library plus the scheduled
 *  flows — not three features. What separates them for a user is simply
 *  what starts the thing: Scheduled runs itself; Prompts and Commands
 *  are started by you, by typing or (later) by speaking. */
const TABS: {
  key: Tab;
  label: string;
  hint: string;
  quiet?: boolean;
}[] = [
  // Automations lead (V13) — the page used to open on Prompts, which are
  // text snippets, not automations.
  { key: "scheduled", label: "AI tasks", hint: "Things the AI does for you on a schedule" },
  { key: "commands", label: "Commands", hint: "Things Promptly does when you ask" },
  { key: "prompts", label: "Prompts", hint: "Text you insert with /" },
  // Set apart deliberately — italic and dimmed. History is a record, not
  // a place you build things, and it shouldn't compete with the three
  // tabs that are actually the feature.
  {
    key: "history",
    label: "History",
    hint: "What has run recently",
    quiet: true,
  },
];


/** Where a command run came from (R-163). */
const SOURCE_LABELS: Record<string, string> = {
  voice: "by voice",
  wyoming: "from a Home Assistant satellite",
  menu: "from the / menu",
  library: "from the library",
  chat: "typed",
};
export function TasksPage() {
  // Without Automations on the account, only the started-by-you tabs
  // (Commands, Prompts, History) remain.
  const canAutomate = useCanUseAutomations();
  const tabs = canAutomate ? TABS : TABS.filter((t) => t.key !== "scheduled");
  // Opens on what the page is named for — automations (V13) — or the tab
  // in the link (?tab=prompts), or the one you used last.
  const [tabState, setTabState] = useState<Tab>(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("tab");
    if (fromUrl && tabs.some((t) => t.key === fromUrl)) return fromUrl as Tab;
    try {
      const last = localStorage.getItem("promptly.automations.tab");
      if (last && tabs.some((t) => t.key === last)) return last as Tab;
    } catch {
      /* storage unavailable */
    }
    return tabs[0].key;
  });
  const tab: Tab = tabs.some((t) => t.key === tabState) ? tabState : tabs[0].key;
  const setTab = (t: Tab) => {
    setTabState(t);
    try {
      localStorage.setItem("promptly.automations.tab", t);
    } catch {
      /* storage unavailable */
    }
  };
  const [commandEditing, setCommandEditing] = useState<Command | null>(null);
  const [commandEditorOpen, setCommandEditorOpen] = useState(false);
  const { data: commands, isLoading: commandsLoading } = useCommands();
  const duplicates = useMemo(() => duplicatePhrases(commands), [commands]);

  const openCommandEditor = (existing: Command | null) => {
    setCommandEditing(existing);
    setCommandEditorOpen(true);
  };

  // ``all`` so workspace-homed automations show too — this page is the one
  // place to audit everything that runs on the account.
  const { data: tasks, isLoading } = useTasks("all");
  const navigate = useNavigate();
  const runTask = useRunTask();
  const update = useUpdateTask();
  const remove = useDeleteTask();
  const duplicate = useDuplicateTask();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Task | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [starter, setStarter] = useState<TaskStarter | null>(null);
  const [credsOpen, setCredsOpen] = useState(false);
  const isMobile = useIsMobile();
  const create = useCreateTask();
  const { data: models } = useAvailableModels();

  // An AI task is one prompt on a schedule: the form, nothing to choose
  // first. (Home automations, the node editor's everyday use, are made on
  // the Home page.)
  const openNew = (from: TaskStarter | null = null) => {
    setEditing(null);
    setStarter(from);
    setFormOpen(true);
  };
  // A flow of several steps: create a blank one and drop straight into the
  // flow editor. Everything (prompt, model, schedule, output) is set in the
  // canvas. Seeds the first AI step with the default model.
  const buildFlow = async () => {
    try {
      const first = (models ?? [])[0];
      const created = await create.mutateAsync({
        title: "Untitled flow",
        prompt: "Describe what this flow should do.",
        provider_id: first?.provider_id ?? null,
        model_id: first?.model_id ?? null,
        use_web_search: false,
        frequency: "daily",
        hour: 9,
        minute: 0,
        weekday: null,
        day_of_month: null,
        timezone:
          Intl.DateTimeFormat().resolvedOptions().timeZone ||
          "Australia/Brisbane",
        // Off until the flow is first saved (the save switches it on) —
        // a blank draft used to run its placeholder prompt daily at 09:00.
        enabled: false,
        notify: true,
        retention_runs: 30,
      });
      await tasksApi.promote(created.id);
      navigate(`/tasks/${created.id}?flow=1`);
    } catch {
      toast.error("Couldn't create the flow. Try again.");
    }
  };
  const openEdit = (task: Task) => {
    // A flow is edited in the flow editor: the form only knows the Simple
    // prompt/model/schedule columns, which a flow doesn't use.
    if (task.is_advanced) {
      navigate(`/tasks/${task.id}?flow=1`);
      return;
    }
    setEditing(task);
    setStarter(null);
    setFormOpen(true);
    setMenuFor(null);
  };

  const onRunNow = async (task: Task) => {
    await runTask.mutateAsync(task.id);
    navigate(`/tasks/${task.id}`);
  };

  // Personal automations first, then one section per home workspace —
  // the page is the account-wide audit view, but home still matters.
  const groups = useMemo(() => {
    const list = tasks ?? [];
    const personal = list.filter((t) => !t.workspace_id);
    const byWs = new Map<string, { title: string; tasks: Task[] }>();
    for (const t of list) {
      if (!t.workspace_id) continue;
      const g = byWs.get(t.workspace_id) ?? {
        title: t.workspace_title ?? "Workspace",
        tasks: [],
      };
      g.tasks.push(t);
      byWs.set(t.workspace_id, g);
    }
    const workspaces = [...byWs.entries()]
      .map(([id, g]) => ({ id, ...g }))
      .sort((a, b) => a.title.localeCompare(b.title));
    return { personal, workspaces };
  }, [tasks]);

  return (
    <>
      <TopNav
        title={canAutomate ? "AI tasks" : "Prompts & commands"}
        subtitle={tabs.find((t) => t.key === tab)?.hint}
        actions={
          <div className="flex items-center gap-2">
            {tab === "history" ? null : tab === "scheduled" ? (
              <>
                {/* Keys and tokens are only ever used by a flow's web steps. */}
                {(tasks ?? []).some((t) => t.is_advanced) && (
                  <Button
                    variant="ghost"
                    leftIcon={<KeyRound className="h-4 w-4" />}
                    onClick={() => setCredsOpen(true)}
                    title="Manage API keys and tokens your flows use"
                  >
                    Credentials
                  </Button>
                )}
                <Button
                  variant="primary"
                  leftIcon={<Plus className="h-4 w-4" />}
                  onClick={() => openNew()}
                >
                  New AI task
                </Button>
              </>
            ) : (
              <Button
                variant="primary"
                leftIcon={<Plus className="h-4 w-4" />}
                onClick={() => openCommandEditor(null)}
              >
                {tab === "prompts" ? "New prompt" : "New command"}
              </Button>
            )}
          </div>
        }
      />
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex h-full w-full max-w-5xl flex-col px-4 py-6">
          <div
            role="tablist"
            aria-label="AI tasks sections"
            className="mb-5 flex gap-1 self-start rounded-lg bg-[var(--surface-2)] p-1"
          >
            {tabs.map((t) => (
              <button
                key={t.key}
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={cn(
                  "rounded-md px-3 py-1.5 text-sm font-medium transition",
                  t.quiet && "italic",
                  tab === t.key
                    ? "bg-[var(--surface)] text-[var(--text)] shadow-sm"
                    : t.quiet
                      // Dimmed via opacity rather than a colour token —
                      // there is no subtler text colour in the palette,
                      // and inventing one for a single tab isn't worth it.
                      ? "text-[var(--text-muted)] opacity-60 hover:opacity-100"
                      : "text-[var(--text-muted)] hover:text-[var(--text)]"
                )}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === "history" && <HistoryTabBody />}

          {tab !== "scheduled" && tab !== "history" && (
            <CommandsTabBody
              tab={tab}
              loading={commandsLoading}
              commands={filterByType(
                commands,
                tab === "prompts" ? "prompt" : "action"
              )}
              duplicates={duplicates}
              onEdit={openCommandEditor}
            />
          )}

          {tab === "scheduled" && (isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="rounded-card border border-[var(--border)] bg-[var(--surface)] p-4"
            >
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="mt-3 h-3 w-1/3" />
              <div className="mt-4 flex items-center justify-between">
                <Skeleton className="h-5 w-20" />
                <Skeleton className="h-5 w-16" />
              </div>
            </div>
          ))}
        </div>
      ) : !tasks || tasks.length === 0 ? (
        <TasksEmptyState onCreate={openNew} />
      ) : (
        <div className="flex flex-col gap-7">
          {[
            { id: "personal", title: "Personal", tasks: groups.personal },
            ...groups.workspaces,
          ]
            .filter((g) => g.tasks.length > 0)
            .map((g) => (
              <section key={g.id}>
                {/* A lone personal section needs no header — the grouping
                    only earns its label once workspace sections exist. */}
                {(groups.workspaces.length > 0 || g.id !== "personal") && (
                  <h2 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {g.id !== "personal" && (
                      <LayoutGrid className="h-3.5 w-3.5" />
                    )}
                    {g.title}
                  </h2>
                )}
                <div className="grid gap-3 sm:grid-cols-2">
          {g.tasks.map((task) => (
            <div
              key={task.id}
              className={cn(
                "group relative cursor-pointer rounded-card border border-[var(--border)] bg-[var(--surface)] p-4 transition hover:border-[var(--highlight)]"
              )}
              onClick={() => navigate(`/tasks/${task.id}`)}
            >
              <div className="flex items-start justify-between gap-2">
                <h3 className="min-w-0 flex-1 truncate font-medium">
                  {task.title}
                </h3>
                <div className="relative shrink-0">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setMenuFor(menuFor === task.id ? null : task.id);
                    }}
                    className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--hover-strong)]"
                    aria-label="Automation actions"
                  >
                    <MoreVertical className="h-4 w-4" />
                  </button>
                  {menuFor === task.id && (
                    <div
                      className="absolute right-0 top-7 z-10 w-36 overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface)] shadow-lg"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        onClick={() => openEdit(task)}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-[var(--hover)]"
                      >
                        <Pencil className="h-3.5 w-3.5" /> Edit
                      </button>
                      <button
                        onClick={async () => {
                          setMenuFor(null);
                          try {
                            await duplicate.mutateAsync(task.id);
                            toast.success(
                              "Duplicated — the copy is paused until you enable it"
                            );
                          } catch {
                            toast.error(
                              "Couldn't duplicate the automation. Please try again."
                            );
                          }
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-[var(--hover)]"
                      >
                        <Copy className="h-3.5 w-3.5" /> Duplicate
                      </button>
                      <button
                        onClick={async () => {
                          setMenuFor(null);
                          const ok = await confirm({
                            title: "Delete automation",
                            message: `Delete "${task.title}" and its runs? This can't be undone.`,
                            confirmLabel: "Delete",
                            danger: true,
                          });
                          if (!ok) return;
                          try {
                            await remove.mutateAsync(task.id);
                            toast.success("Automation deleted");
                          } catch {
                            toast.error(
                              "Couldn't delete the automation. Please try again."
                            );
                          }
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-[var(--danger)] hover:bg-[var(--danger-bg)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Delete
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                <span>{task.schedule_label}</span>
                {task.use_web_search && (
                  <span className="inline-flex items-center gap-1">
                    <Globe className="h-3 w-3" /> Web
                  </span>
                )}
              </div>

              <div className="mt-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {task.latest_run ? (
                    <RunStatusChip status={task.latest_run.status} />
                  ) : (
                    <span className="text-xs text-[var(--text-muted)]">
                      No runs yet
                    </span>
                  )}
                  {task.enabled ? (
                    <span className="text-xs text-[var(--text-muted)]">
                      Next {relativeTime(task.next_run_at)}
                    </span>
                  ) : (
                    <span className="text-xs text-amber-600 dark:text-amber-400">
                      Paused
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      update.mutate({
                        id: task.id,
                        input: { enabled: !task.enabled },
                      });
                    }}
                    className="rounded px-2 py-1 text-xs text-[var(--text-muted)] hover:bg-[var(--hover-strong)]"
                  >
                    {task.enabled ? "Pause" : "Resume"}
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void onRunNow(task);
                    }}
                    className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-[var(--accent-text)] hover:bg-[color-mix(in_srgb,var(--text)_7%,transparent)]"
                  >
                    <Play className="h-3 w-3" /> Run now
                  </button>
                </div>
              </div>
            </div>
          ))}
                </div>
              </section>
            ))}
        </div>
      ))}

          {/* Several steps, branches, sending the result somewhere: still
              here, for a bigger screen, and no longer the first thing asked. */}
          {tab === "scheduled" && !isLoading && !isMobile && (
            <p className="mt-6 text-xs text-[var(--text-muted)]">
              Need several steps, or the result sent somewhere?{" "}
              <button type="button" onClick={() => void buildFlow()} className="font-medium text-[var(--accent-text)] underline-offset-2 hover:underline">
                Build a flow
              </button>
              . Automations for your home's lights and speakers are made on the Home page.
            </p>
          )}

          <CredentialsModal
            open={credsOpen}
            onClose={() => setCredsOpen(false)}
          />

          <CommandEditorModal
            open={commandEditorOpen}
            onClose={() => setCommandEditorOpen(false)}
            command={commandEditing}
            defaultActionType={
              (tab === "prompts" ? "prompt" : "automation") as CommandActionType
            }
          />

          <TaskFormModal
            open={formOpen}
            onClose={() => setFormOpen(false)}
            task={editing}
            starter={starter}
            onSaved={(t) => {
              if (!editing) navigate(`/tasks/${t.id}`);
            }}
          />
        </div>
      </div>
    </>
  );
}

/** What has run, most recent first.
 *
 * The one thing this has to make legible is *why* something did or
 * didn't do what was expected — so the utterance sits next to the
 * command name and the source, rather than the run being reduced to a
 * timestamp and a tick. "Works when I type it, never when I say it" is
 * a diagnosis you can reach from this list and nowhere else.
 */
function HistoryTabBody() {
  const { data, isLoading } = useCommandHistory();

  if (isLoading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }

  if (!data?.length) {
    return (
      <EmptyState
        icon={<History className="h-6 w-6" />}
        title="Nothing has run yet"
        description="Prompts and commands you run — by typing or by voice — show up here."
      />
    );
  }

  return (
    <ul className="divide-y divide-[var(--border)] overflow-hidden rounded-card border border-[var(--border)] bg-[var(--surface)]">
      {data.map((run) => (
        <li key={run.id} className="flex items-start gap-3 px-4 py-3">
          <span className="mt-0.5 shrink-0" title={run.ok ? "Ran" : "Failed"}>
            {run.ok ? (
              <Check className="h-4 w-4 text-[var(--success,#16a34a)]" />
            ) : (
              <X className="h-4 w-4 text-[var(--danger,#dc2626)]" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="truncate text-sm font-medium text-[var(--text)]">
                {run.command_name}
              </span>
              <span className="text-xs text-[var(--text-muted)]">
                {SOURCE_LABELS[run.source] ?? "typed"}
              </span>
            </div>
            {run.utterance && (
              <p className="mt-0.5 truncate text-xs italic text-[var(--text-muted)]">
                “{run.utterance}”
              </p>
            )}
            {run.detail && (
              <p className="mt-0.5 line-clamp-2 text-xs text-[var(--text-muted)]">
                {run.detail}
              </p>
            )}
          </div>
          <time
            className="shrink-0 text-xs text-[var(--text-muted)]"
            dateTime={run.created_at}
            title={new Date(run.created_at).toLocaleString()}
          >
            {new Date(run.created_at).toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })}
          </time>
        </li>
      ))}
    </ul>
  );
}

function CommandsTabBody({
  tab,
  loading,
  commands,
  duplicates,
  onEdit,
}: {
  tab: Tab;
  loading: boolean;
  commands: Command[];
  duplicates: Set<string>;
  onEdit: (command: Command | null) => void;
}) {
  if (loading) {
    return (
      <div className="flex flex-col gap-2">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-20 w-full rounded-card" />
        ))}
      </div>
    );
  }
  const isPrompts = tab === "prompts";
  return (
    <CommandList
      commands={commands}
      duplicates={duplicates}
      emptyTitle={isPrompts ? "No saved prompts yet" : "No commands yet"}
      emptyDescription={
        isPrompts
          ? "Save the prompts you retype. Insert one with / in any chat."
          : "Teach Promptly to do something when you ask — run an automation, or call a connected tool. Pick one with / in chat."
      }
      emptyAction={
        <Button
          variant="primary"
          leftIcon={<Plus className="h-4 w-4" />}
          onClick={() => onEdit(null)}
        >
          {isPrompts ? "New prompt" : "New command"}
        </Button>
      }
      onEdit={onEdit}
    />
  );
}

/** Somewhere to start: each opens the form already filled in. */
const STARTERS: TaskStarter[] = [
  {
    title: "Morning news",
    prompt: "Find today's main news stories for where I live and the world. Give me the ten that matter most, grouped by topic, two sentences each, with a link.",
    useWebSearch: true,
    time: "07:00",
  },
  {
    title: "Today's weather",
    prompt: "What's the weather today where I live? Tell me the temperature range, the chance of rain, and whether I need a jacket or an umbrella, in three sentences.",
    useWebSearch: true,
    time: "06:30",
  },
  {
    title: "My week ahead",
    prompt: "Look at my calendar and tasks for the coming week. Tell me what's on each day, what needs getting ready, and anything that clashes.",
    useWebSearch: false,
    frequency: "weekly",
    time: "18:00",
  },
];

function TasksEmptyState({ onCreate }: { onCreate: (from?: TaskStarter | null) => void }) {
  return (
    <div className="flex flex-col items-center gap-5">
      <EmptyState
        icon={<CalendarClock className="h-5 w-5" />}
        title="No AI tasks yet"
        description="Have the AI do something for you on a schedule, like a morning news digest or a look at the week ahead. Each run is saved for you to read."
        action={
          <Button
            variant="primary"
            leftIcon={<Plus className="h-4 w-4" />}
            onClick={() => onCreate()}
          >
            New AI task
          </Button>
        }
      />
      <div className="w-full max-w-xl">
        <p className="mb-2 text-center text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Or start from one of these</p>
        <ul className="grid gap-2 sm:grid-cols-3">
          {STARTERS.map((s) => (
            <li key={s.title}>
              <button
                type="button"
                onClick={() => onCreate(s)}
                className="h-full w-full rounded-card border border-[var(--border)] bg-[var(--surface)] p-3 text-left transition hover:border-[var(--highlight)]"
              >
                <span className="block text-sm font-medium text-[var(--text)]">{s.title}</span>
                <span className="mt-1 block text-xs text-[var(--text-muted)]">{s.frequency === "weekly" ? "Once a week" : "Every morning"}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
