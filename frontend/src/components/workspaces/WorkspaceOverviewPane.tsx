import { workspaceDefaultsApi } from "@/api/workspaceDefaults";
import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Brain,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Circle,
  Clock,
  Columns3,
  FileText,
  Layers,
  Loader2,
  MessageSquare,
  MessagesSquare,
  PenTool,
  RefreshCw,
  Settings2,
  Shapes,
  Sparkles,
  Table2,
  X,
} from "lucide-react";

// One-time (until manually dismissed) context-banner flag, shared across
// every workspace — once the user understands that items become context,
// they don't need reminding on each one.
const CONTEXT_BANNER_KEY = "promptly.ws.contextBannerDismissed";

import { useQuery } from "@tanstack/react-query";

import {
  workspacesApi,
  type WorkspaceActivityEvent,
  type WorkspaceItemNode,
  type WorkspaceTask,
} from "@/api/workspaces";
import {
  useRegenerateWorkspaceMemory,
  useReindexWorkspace,
  useUpdateWorkspaceTask,
  useWorkspace,
  useWorkspaceMemory,
  useWorkspaceOverview,
  useWorkspaceTasks,
  useWorkspaceTree,
} from "@/hooks/useWorkspaces";
import { formatRelativeTime } from "@/components/files/helpers";
import { relativeTime } from "@/components/tasks/RunStatusChip";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { toast } from "@/store/toastStore";
import { cn } from "@/utils/cn";
import { WorkspaceFilesPanel } from "./WorkspaceFilesPanel";
import { itemKindWord } from "@/components/workspaces/itemKindWord";

/**
 * Workspace home (redesigned, Batch 8).
 *
 * The old home led with stat tiles and a catalog dump; this one is built
 * around the four questions a project hub must answer the moment it
 * opens:
 *
 *   1. *What is this?*      — identity header (accent, members, freshness)
 *   2. *Ask me anything*    — grounded Q&A hero, answers inline with
 *                             citations that jump to the exact passage
 *   3. *What needs me?*     — due/overdue cards, completable in place
 *   4. *Where was I?*       — resume cards + the activity feed
 *
 * Housekeeping (drive, memory, indexing health, counts) lives in a quiet
 * side rail. The workspace map is gone from the page — it's AI plumbing,
 * and the real tree is 20px to the left.
 */
export function WorkspaceOverviewPane({
  workspaceId,
  onOpenItem,
  canEdit,
  onOpenSettings,
  onOpenDrive,
}: {
  workspaceId: string;
  title: string;
  onOpenItem: (node: WorkspaceItemNode) => void;
  canEdit: boolean;
  /** Opens the workspace settings pane (full memory editor lives there). */
  onOpenSettings?: () => void;
  /** Opens the workspace drive (full file browser). */
  onOpenDrive?: () => void;
}) {
  const { data: overview } = useWorkspaceOverview(workspaceId);
  const { data: boardTasks } = useWorkspaceTasks(workspaceId);
  const { data: tree } = useWorkspaceTree(workspaceId);
  const { data: workspace } = useWorkspace(workspaceId);
  const [bannerDismissed, setBannerDismissed] = useState(
    () => localStorage.getItem(CONTEXT_BANNER_KEY) === "1"
  );
  const dismissBanner = () => {
    localStorage.setItem(CONTEXT_BANNER_KEY, "1");
    setBannerDismissed(true);
  };

  // Indexing-health rollup across tree items + pinned files, so "the AI
  // hasn't caught up with X yet" stops being invisible.
  // No embedding model → nothing will ever finish indexing; say so rather
  // than spin forever (R-261). Unknown (still loading) counts as ready.
  const { data: wsDefaults } = useQuery({
    queryKey: ["workspace-defaults"],
    queryFn: () => workspaceDefaultsApi.get(),
    staleTime: 60_000,
  });
  const searchReady = wsDefaults?.embedding_configured !== false;
  const reindex = useReindexWorkspace(workspaceId);
  const isOwner = workspace?.access_role === "owner";
  const indexing = useMemo(() => {
    const flat: WorkspaceItemNode[] = [];
    const walk = (nodes: WorkspaceItemNode[]) => {
      for (const n of nodes) {
        if (n.kind !== "folder") flat.push(n);
        if (n.children.length) walk(n.children);
      }
    };
    walk(tree ?? []);
    const inContext = flat.filter(
      (n) => n.kind !== "task" && n.context_enabled !== false
    ).length;
    const files = workspace?.files ?? [];
    const contextFiles = files.filter((f) => f.context_enabled).length;
    const isPendingStatus = (s: string | null | undefined) =>
      s === "queued" || s === "embedding";
    const pending =
      flat.filter(
        (n) => n.context_enabled !== false && isPendingStatus(n.indexing_status)
      ).length +
      files.filter(
        (f) =>
          f.context_enabled &&
          isPendingStatus(f.indexing_status) &&
          // Images never index (they ride the vision path) and sit at
          // "queued" forever — don't report them as stuck.
          !f.mime_type.toLowerCase().startsWith("image/")
      ).length;
    const failedNames = [
      ...flat
        .filter((n) => n.indexing_status === "failed")
        .map((n) => n.title || "Untitled"),
      ...files
        .filter((f) => f.indexing_status === "failed")
        .map((f) => f.filename),
    ];
    return { inContext: inContext + contextFiles, pending, failedNames };
  }, [tree, workspace?.files]);

  const open = (
    partial: Pick<WorkspaceItemNode, "id" | "kind" | "ref_id" | "title">
  ) =>
    onOpenItem({
      ...partial,
      icon: null,
      position: 0,
      indexing_status: null,
      children: [],
    });

  // Deep-citation jump for the Ask hero: seed the highlight, then open.
  const flatTree = useMemo(() => {
    const out: WorkspaceItemNode[] = [];
    const walk = (nodes: WorkspaceItemNode[]) => {
      for (const n of nodes) {
        out.push(n);
        if (n.children.length) walk(n.children);
      }
    };
    walk(tree ?? []);
    return out;
  }, [tree]);
  const counts = overview?.counts;
  const recent = overview?.recent ?? [];
  const noteChecks = overview?.tasks ?? [];
  // A brand-new workspace gets a guided "get started" card instead of a
  // wall of empty sections.
  const isEmpty =
    (counts?.notes ?? 0) +
      (counts?.canvases ?? 0) +
      (counts?.boards ?? 0) +
      (counts?.sheets ?? 0) +
      (counts?.chats ?? 0) +
      (counts?.rosters ?? 0) +
      (counts?.discussions ?? 0) +
      (counts?.files ?? 0) ===
    0;

  return (
    <div className="mx-auto w-full max-w-5xl px-5 py-5">
      {/* Its name, and who is in it, are at the top of the page. */}
      {workspace?.description && <p className="max-w-xl text-sm text-[var(--text-muted)]">{workspace.description}</p>}

      {isEmpty && canEdit ? (
        <GettingStarted />
      ) : !bannerDismissed ? (
        <div className="relative mt-4 flex items-start gap-2 rounded-card border border-[var(--border)] bg-[var(--surface)] px-3 py-2 pr-8 text-xs text-[var(--text-muted)]">
          <span>Chats in here know the pages, boards and files you add. To keep one out, turn off its bolt in the list.</span>
          <button
            type="button"
            onClick={dismissBanner}
            aria-label="Dismiss"
            title="Dismiss"
            className="absolute right-1.5 top-1.5 rounded p-1 text-[var(--text-muted)] transition hover:bg-[var(--hover)] hover:text-[var(--text)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {/* Ask hero removed — the single Ask/Search surface is the ⌘K palette
          (the "Ask" button by Back). */}

      {/* ---- Two-column body ------------------------------------------ */}
      <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-3">
        {/* Main column */}
        <div className="min-w-0 space-y-8 lg:col-span-2">
          <NeedsAttention
            workspaceId={workspaceId}
            tasks={boardTasks ?? []}
            tree={flatTree}
            canEdit={canEdit}
            onOpen={open}
          />

          {recent.length > 0 && (
            <section>
              <SectionTitle>Pick up where you left off</SectionTitle>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {recent.slice(0, 6).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() =>
                      open({
                        id: r.id,
                        kind: r.kind as WorkspaceItemNode["kind"],
                        ref_id: r.ref_id,
                        title: r.title,
                      })
                    }
                    className="group flex flex-col gap-1.5 rounded-card border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-left transition hover:border-[var(--highlight)] hover:bg-[var(--hover)]"
                  >
                    <span className="flex items-center gap-1.5 text-xs first-letter:uppercase text-[var(--text-muted)]">
                      <KindIcon kind={r.kind} className="h-3.5 w-3.5" />
                      {itemKindWord(r.kind)}
                    </span>
                    <span className="line-clamp-2 text-sm font-medium leading-snug text-[var(--text)]">
                      {r.title || "Untitled"}
                    </span>
                    {r.updated_at && (
                      <span className="mt-auto text-xs text-[var(--text-muted)]">
                        {formatRelativeTime(r.updated_at)}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </section>
          )}

          <ActivitySection workspaceId={workspaceId} onOpen={open} />

          {/* Checkboxes living inside notes — secondary, collapsed. */}
          {noteChecks.length > 0 && (
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center gap-1 text-xs font-semibold text-[var(--text-muted)] transition hover:text-[var(--text)]">
                <ChevronRight className="h-3 w-3 shrink-0 transition-transform group-open:rotate-90" />
                Checklists in pages ({noteChecks.filter((t) => !t.checked).length}{" "}
                open)
              </summary>
              <div className="mt-2 space-y-0.5">
                {noteChecks.slice(0, 12).map((t, i) => (
                  <button
                    key={`${t.note_item_id}-${i}`}
                    type="button"
                    onClick={() =>
                      open({
                        id: t.note_item_id,
                        kind: "note",
                        ref_id: t.note_ref_id,
                        title: t.note_title,
                      })
                    }
                    className="flex w-full items-start gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-[var(--hover)]"
                  >
                    {t.checked ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    ) : (
                      <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span
                        className={
                          t.checked
                            ? "text-[var(--text-muted)] line-through"
                            : "text-[var(--text)]"
                        }
                      >
                        {t.text}
                      </span>
                      <span className="ml-2 text-xs text-[var(--text-muted)]">
                        {t.note_title}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </details>
          )}
        </div>

        {/* Side rail — housekeeping */}
        <div className="min-w-0 space-y-6">
          {!isEmpty && (
            <section className="rounded-card border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--text-muted)]">
                {(
                  [
                    // [key, singular, plural, count, Icon] — explicit plural so
                    // "canvas" reads "canvases", not the naive +"s" "canvass".
                    ["note", "page", "pages", counts?.notes ?? 0, FileText],
                    ["board", "board", "boards", counts?.boards ?? 0, Columns3],
                    ["sheet", "sheet", "sheets", counts?.sheets ?? 0, Table2],
                    ["canvas", "canvas", "canvases", counts?.canvases ?? 0, PenTool],
                    ["roster", "roster", "rosters", counts?.rosters ?? 0, CalendarDays],
                    ["discussion", "discussion", "discussions", counts?.discussions ?? 0, MessagesSquare],
                    ["chat", "chat", "chats", counts?.chats ?? 0, MessageSquare],
                    ["file", "file", "files", counts?.files ?? 0, Layers],
                  ] as const
                )
                  .filter(([, , , v]) => v > 0)
                  .map(([key, one, many, v, Icon]) => (
                    <span key={key} className="inline-flex items-center gap-1">
                      <Icon className="h-3 w-3" />
                      {v} {v === 1 ? one : many}
                    </span>
                  ))}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--border)] pt-2 text-xs text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />
                  Chats know {indexing.inContext} of them
                </span>
                {indexing.pending > 0 && searchReady && (
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Reading {indexing.pending}
                  </span>
                )}
                {indexing.pending > 0 && !searchReady && (
                  <span
                    className="inline-flex items-center gap-1.5 text-[var(--warning)]"
                    title="An admin can turn this on in Settings, This Promptly, Models."
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--warning)]" />
                    Chats can't look things up yet
                  </span>
                )}
                {indexing.failedNames.length > 0 && (
                  <span
                    className="inline-flex items-center gap-1.5 text-[var(--danger)]"
                    title={`Couldn't be read: ${indexing.failedNames.join(", ")}`}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--danger)]" />
                    {indexing.failedNames.length} failed
                    {isOwner && searchReady && (
                      <button
                        type="button"
                        disabled={reindex.isPending}
                        onClick={() =>
                          reindex.mutate(
                            { failedOnly: true },
                            {
                              onSuccess: () => toast.success("Retrying — this can take a minute."),
                              onError: () => toast.error("Couldn't start the retry."),
                            }
                          )
                        }
                        className="ml-1 rounded px-1 font-medium underline-offset-2 hover:underline disabled:opacity-50"
                      >
                        Retry
                      </button>
                    )}
                  </span>
                )}
                {isOwner && searchReady && (
                  <button
                    type="button"
                    disabled={reindex.isPending}
                    title="Re-embed every file, item and chat in this workspace"
                    onClick={() =>
                      reindex.mutate(undefined, {
                        onSuccess: () => toast.success("Re-indexing the workspace."),
                        onError: () => toast.error("Couldn't start the re-index."),
                      })
                    }
                    className="ml-auto rounded px-1 hover:text-[var(--text)] hover:underline disabled:opacity-50"
                  >
                    Re-index
                  </button>
                )}
              </div>
            </section>
          )}

          <WorkspaceFilesPanel
            workspaceId={workspaceId}
            canEdit={canEdit}
            compact
            onOpenDrive={onOpenDrive}
          />

          <MemoryCard
            workspaceId={workspaceId}
            canEdit={canEdit}
            onOpenSettings={onOpenSettings}
          />

          {overview?.health &&
            (overview.health.stale.length > 0 ||
              overview.health.heavy.length > 0) && (
              <KnowledgeHealthCard health={overview.health} onOpen={open} />
            )}
        </div>
      </div>
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="mb-2 text-[15px] font-semibold">
      {children}
    </h2>
  );
}

// --------------------------------------------------------------------
// Needs attention — open cards, worst first, completable in place
// --------------------------------------------------------------------
function NeedsAttention({
  workspaceId,
  tasks,
  tree,
  canEdit,
  onOpen,
}: {
  workspaceId: string;
  tasks: WorkspaceTask[];
  tree: WorkspaceItemNode[];
  canEdit: boolean;
  onOpen: (
    node: Pick<WorkspaceItemNode, "id" | "kind" | "ref_id" | "title">
  ) => void;
}) {
  const update = useUpdateWorkspaceTask(workspaceId);
  const boardsById = useMemo(
    () => new Map(tree.filter((n) => n.kind === "board").map((n) => [n.id, n])),
    [tree]
  );

  const openTasks = useMemo(() => {
    const now = Date.now();
    const soonCutoff = now + 3 * 24 * 3600 * 1000;
    const bucket = (t: WorkspaceTask) => {
      if (!t.due_at) return 2;
      const due = +new Date(t.due_at);
      if (due < now) return 0; // overdue
      if (due < soonCutoff) return 1; // due within 3 days
      return 2;
    };
    return tasks
      .filter((t) => t.status !== "done")
      .sort((a, b) => {
        const ba = bucket(a);
        const bb = bucket(b);
        if (ba !== bb) return ba - bb;
        const da = a.due_at ? +new Date(a.due_at) : Infinity;
        const dbb = b.due_at ? +new Date(b.due_at) : Infinity;
        if (da !== dbb) return da - dbb;
        const prio = { high: 0, medium: 1, low: 2 } as const;
        return (prio[a.priority] ?? 1) - (prio[b.priority] ?? 1);
      });
  }, [tasks]);

  if (openTasks.length === 0) return null;

  const dueLabel = (t: WorkspaceTask): { text: string; cls: string } | null => {
    if (!t.due_at) return null;
    const due = +new Date(t.due_at);
    const now = Date.now();
    if (due < now)
      return { text: `overdue — ${relativeTime(t.due_at)}`, cls: "text-[var(--danger)]" };
    if (due < now + 3 * 24 * 3600 * 1000)
      return {
        text: `due ${new Date(t.due_at).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}`,
        cls: "text-[var(--warning)]",
      };
    return {
      text: `due ${new Date(t.due_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`,
      cls: "text-[var(--text-muted)]",
    };
  };

  return (
    <section>
      <SectionTitle>
        Needs attention ({openTasks.length} open)
      </SectionTitle>
      <div className="overflow-hidden rounded-card border border-[var(--border)] bg-[var(--surface)]">
        {openTasks.slice(0, 6).map((t, i) => {
          const board = t.board_item_id
            ? boardsById.get(t.board_item_id)
            : undefined;
          const due = dueLabel(t);
          return (
            <div
              key={t.id}
              className={cn(
                "group flex items-center gap-2.5 px-3 py-2",
                i > 0 && "border-t border-[var(--border)]"
              )}
            >
              <button
                type="button"
                disabled={!canEdit || update.isPending}
                title={canEdit ? "Mark done" : undefined}
                onClick={() =>
                  update.mutate(
                    { taskId: t.id, payload: { status: "done", done: true } },
                    {
                      onSuccess: () => toast.success(`Completed “${t.title}”`),
                    }
                  )
                }
                className="shrink-0 text-[var(--text-muted)] transition hover:text-[var(--success)] disabled:cursor-default"
              >
                <Circle className="h-4 w-4 group-hover:hidden" />
                <CheckCircle2 className="hidden h-4 w-4 group-hover:block" />
              </button>
              <button
                type="button"
                disabled={!board}
                onClick={() => board && onOpen(board)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
                title={board ? `Open “${board.title}”` : undefined}
              >
                <span
                  className={cn(
                    "h-1.5 w-1.5 shrink-0 rounded-full",
                    t.priority === "high"
                      ? "bg-[var(--danger)]"
                      : t.priority === "medium"
                        ? "bg-[var(--warning)]"
                        : "bg-[color-mix(in_srgb,var(--text-muted)_50%,transparent)]"
                  )}
                  title={`${t.priority} priority`}
                />
                <span className="truncate text-sm text-[var(--text)]">
                  {t.title}
                </span>
                {due && (
                  <span className={cn("shrink-0 text-xs", due.cls)}>
                    {due.text}
                  </span>
                )}
                {board && (
                  <span className="ml-auto hidden shrink-0 items-center gap-1 text-xs text-[var(--text-muted)] sm:inline-flex">
                    {board.title}
                    <ArrowRight className="h-3 w-3 opacity-0 transition group-hover:opacity-100" />
                  </span>
                )}
              </button>
            </div>
          );
        })}
        {openTasks.length > 6 && (
          <div className="border-t border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-muted)]">
            +{openTasks.length - 6} more on the board
          </div>
        )}
      </div>
    </section>
  );
}

/** Merged newest-first feed: item creations, comments, card activity. */
function ActivitySection({
  workspaceId,
  onOpen,
}: {
  workspaceId: string;
  onOpen: (node: Pick<WorkspaceItemNode, "id" | "kind" | "ref_id" | "title">) => void;
}) {
  const { data } = useQuery({
    queryKey: ["workspaces", "activity", workspaceId],
    queryFn: () => workspacesApi.activity(workspaceId),
    refetchInterval: 60_000,
  });
  const events = data?.events ?? [];
  if (events.length === 0) return null;

  const verb = (e: WorkspaceActivityEvent) => {
    switch (e.kind) {
      case "item_created":
        return `created ${e.item_kind === "folder" ? "folder" : itemKindWord(e.item_kind)} “${e.item_title}”`;
      case "item_comment":
        return `commented on “${e.item_title}”`;
      case "card_comment":
        return `commented on card “${e.item_title}”`;
      default:
        return `${e.text} — “${e.item_title}”`;
    }
  };

  return (
    <section>
      <SectionTitle>Activity</SectionTitle>
      <div className="space-y-0.5">
        {events.slice(0, 15).map((e, i) => (
          <button
            key={`${e.kind}-${e.created_at}-${i}`}
            type="button"
            disabled={!e.item_id}
            onClick={() =>
              e.item_id &&
              onOpen({
                id: e.item_id,
                kind: (e.item_kind ?? "note") as WorkspaceItemNode["kind"],
                ref_id: null,
                title: e.item_title,
              })
            }
            className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-[var(--hover)] disabled:cursor-default disabled:hover:bg-transparent"
          >
            {e.actor ? (
              <UserAvatar
                name={e.actor.username}
                avatarUrl={e.actor.avatar_url}
                color={e.actor.avatar_color}
                size={20}
                className="mt-0.5"
              />
            ) : (
              <span className="mt-0.5 inline-block h-5 w-5 shrink-0 rounded-full bg-[var(--surface-2)]" />
            )}
            <span className="min-w-0 flex-1">
              <span className="text-[var(--text)]">
                <span className="font-medium">
                  {e.actor?.username ?? "Someone"}
                </span>{" "}
                <span className="text-[var(--text-muted)]">{verb(e)}</span>
              </span>
              {(e.kind === "item_comment" || e.kind === "card_comment") &&
                e.text && (
                  <span className="mt-0.5 line-clamp-1 block text-xs text-[var(--text-muted)]">
                    {e.text}
                  </span>
                )}
            </span>
            <span className="shrink-0 text-xs text-[var(--text-muted)]">
              {relativeTime(e.created_at)}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** Knowledge health (4.8) — stale + oversized context items (side rail). */
function KnowledgeHealthCard({
  health,
  onOpen,
}: {
  health: NonNullable<
    import("@/api/workspaces").WorkspaceOverview["health"]
  >;
  onOpen: (
    node: Pick<WorkspaceItemNode, "id" | "kind" | "ref_id" | "title">
  ) => void;
}) {
  return (
    <section className="rounded-card border border-[var(--border)] bg-[var(--surface)] p-4">
      <h2 className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
        <AlertTriangle className="h-3.5 w-3.5 text-[var(--warning)]" />
        Worth a look
      </h2>
      <p className="mb-3 text-xs text-[var(--text-muted)]">
        Chats take everything in here as true today.
      </p>
      {health.stale.length > 0 && (
        <div className="mb-3">
          <div className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
            Not changed for two months
          </div>
          <div className="flex flex-wrap gap-1.5">
            {health.stale.map((s) => (
              <button
                key={s.item_id}
                type="button"
                onClick={() =>
                  onOpen({
                    id: s.item_id,
                    kind: s.kind as WorkspaceItemNode["kind"],
                    ref_id: s.ref_id,
                    title: s.title,
                  })
                }
                className="inline-flex max-w-full items-center gap-1.5 truncate rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs text-[var(--text)] transition hover:bg-[var(--hover)]"
                title={`Last touched ${s.updated_at ? formatRelativeTime(s.updated_at) : "long ago"}. Bring it up to date, or turn off its bolt`}
              >
                <Clock className="h-3 w-3 shrink-0 text-[var(--warning)]" />
                <span className="truncate">{s.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {health.heavy.length > 0 && (
        <div>
          <div className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
            The longest ones
          </div>
          <div className="flex flex-wrap gap-1.5">
            {health.heavy.map((h) => (
              <button
                key={h.item_id}
                type="button"
                onClick={() =>
                  onOpen({
                    id: h.item_id,
                    kind: h.kind as WorkspaceItemNode["kind"],
                    ref_id: h.ref_id,
                    title: h.title,
                  })
                }
                className="inline-flex max-w-full items-center gap-1.5 truncate rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs text-[var(--text)] transition hover:bg-[var(--hover)]"
                title="A very long page leaves less room for the others. Split it, or turn off its bolt."
              >
                <Layers className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <span className="truncate">{h.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/** First-run guidance shown on an empty workspace home. */
function GettingStarted() {
  const steps: Array<{ icon: typeof FileText; title: string; body: string }> = [
    {
      icon: FileText,
      title: "Add a page or upload a file",
      body: "Press New, or drop files here below.",
    },
    {
      icon: MessageSquare,
      title: "Start a chat",
      body: "It already knows everything in here.",
    },
    {
      icon: Sparkles,
      title: "Ask about all of it",
      body: "The answer says which page or file it comes from.",
    },
  ];
  return (
    <section className="mt-5 rounded-card border border-[var(--border)] bg-[var(--surface)] p-5">
      <h2 className="text-sm font-semibold text-[var(--text)]">
        Get started
      </h2>
      
      <ol className="mt-4 space-y-3">
        {steps.map((s, i) => (
          <li key={i} className="flex items-start gap-3">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--well)] text-xs font-semibold">
              {i + 1}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-sm font-medium text-[var(--text)]">
                <s.icon className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                {s.title}
              </div>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">{s.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function KindIcon({ kind, className }: { kind: string; className?: string }) {
  const cls = className ?? "h-4 w-4 shrink-0";
  switch (kind) {
    case "canvas":
      return <Shapes className={cls} />;
    case "chat":
      return <MessageSquare className={cls} />;
    case "board":
      return <Columns3 className={cls} />;
    case "sheet":
      return <Table2 className={cls} />;
    case "discussion":
      return <MessagesSquare className={cls} />;
    default:
      return <FileText className={cls} />;
  }
}

// --------------------------------------------------------------------
// Workspace memory card (side rail)
// --------------------------------------------------------------------

const MEMORY_MODE_LABELS: Record<string, string> = {
  off: "Off",
  auto: "Auto",
  manual: "Self-managed",
};

function MemoryCard({
  workspaceId,
  canEdit,
  onOpenSettings,
}: {
  workspaceId: string;
  canEdit: boolean;
  onOpenSettings?: () => void;
}) {
  const { data: memory } = useWorkspaceMemory(workspaceId);
  const regenerate = useRegenerateWorkspaceMemory(workspaceId);
  if (!memory) return null;

  const mode = memory.memory_mode;
  const off = mode === "off";

  return (
    <section className="rounded-card border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
      <h2 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
        <Brain className="h-3.5 w-3.5" />
        What it remembers
      </h2>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span
          className={cn(
            "rounded-full px-2 py-0.5 font-medium",
            off
              ? "bg-[var(--hover-strong)] text-[var(--text-muted)]"
              : "bg-[var(--well)]"
          )}
        >
          {MEMORY_MODE_LABELS[mode] ?? mode}
        </span>
        <span className="text-[var(--text-muted)]">
          {off
            ? "No memory is kept or used."
            : memory.exists && memory.updated_at
              ? `Updated ${formatRelativeTime(memory.updated_at)}`
              : "Grows with the chats and pages."}
        </span>
      </div>
      {!off && memory.exists && memory.markdown.trim() && (
        <p className="mt-2 line-clamp-3 whitespace-pre-line text-xs leading-relaxed text-[var(--text-muted)]">
          {memoryPreview(memory.markdown)}
        </p>
      )}
      {!off && memory.last_status === "failed" && (
        <div className="mt-2 flex items-start gap-1.5 rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-2.5 py-1.5 text-xs text-[var(--danger)]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            The last update failed
            {memory.last_attempt_at
              ? ` ${formatRelativeTime(memory.last_attempt_at)}`
              : ""}
            {memory.last_error ? ` — ${memory.last_error}` : "."}
            {canEdit ? " See Memory in Settings." : ""}
          </span>
        </div>
      )}
      <div className="mt-2.5 flex items-center gap-1.5">
        {canEdit && !off && (
          <button
            type="button"
            onClick={() =>
              regenerate.mutate(undefined, {
                onError: () =>
                  toast.error(
                    "Couldn't update it. See Memory in Settings."
                  ),
              })
            }
            disabled={regenerate.isPending}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] px-2 py-1 text-xs font-medium text-[var(--text-muted)] transition hover:border-[var(--highlight)] hover:text-[var(--text)] disabled:opacity-50"
          >
            {regenerate.isPending ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <RefreshCw className="h-3 w-3" />
            )}
            {regenerate.isPending ? "Updating…" : "Update now"}
          </button>
        )}
        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] px-2 py-1 text-xs font-medium text-[var(--text-muted)] transition hover:border-[var(--highlight)] hover:text-[var(--text)]"
            title={
              off
                ? "Turn memory on in Settings"
                : "View or edit the memory in Settings"
            }
          >
            <Settings2 className="h-3 w-3" />
            {off ? "Turn on" : "Read or change"}
          </button>
        )}
      </div>
    </section>
  );
}

/** Strip markdown headings/fences so the 3-line preview reads as prose. */
function memoryPreview(md: string): string {
  return md
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .map((l) => l.replace(/^#+\s*/, "").replace(/^[-*]\s+/, "• ").trim())
    .filter(Boolean)
    .slice(0, 6)
    .join("\n");
}
