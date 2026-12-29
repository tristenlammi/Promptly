import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Archive,
  ArrowUpDown,
  LayoutGrid,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";

import { Button } from "@/components/shared/Button";
import { ConfirmDoubleModal } from "@/components/shared/ConfirmDoubleModal";
import { WorkspaceCard } from "@/components/workspaces/WorkspaceCard";
import { NewWorkspaceModal } from "@/components/workspaces/NewWorkspaceModal";
import { TopNav } from "@/components/layout/TopNav";
import {
  useArchiveWorkspace,
  useWorkspaces,
  useDeleteWorkspace,
  useRestoreWorkspace,
  useTrashedWorkspaces,
  useUnarchiveWorkspace,
} from "@/hooks/useWorkspaces";
import type { WorkspaceSummary } from "@/api/workspaces";
import { ErrorState } from "@/components/shared/Callout";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { WORKSPACE_DELETE_LOSES } from "@/components/workspaces/workspaceCopy";

type Tab = "active" | "archived";
type SortKey = "updated" | "created" | "title" | "content";

const SORT_LABELS: Record<SortKey, string> = {
  updated: "Recently updated",
  created: "Recently created",
  title: "Title A–Z",
  content: "Most content",
};

/** Workspaces home — tabbed (Active / Archive). */
export function WorkspacesPage() {
  const navigate = useNavigate();
  const [wizardOpen, setWizardOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("active");

  const {
    data: activeWorkspaces,
    isLoading: activeLoading,
    isError: activeError,
    refetch: refetchActive,
  } = useWorkspaces({ archived: false });
  const {
    data: archivedWorkspaces,
    isLoading: archivedLoading,
    isError: archivedError,
    refetch: refetchArchived,
  } = useWorkspaces({ archived: true });
  const { data: trashed } = useTrashedWorkspaces(tab === "archived");
  const restoreMutation = useRestoreWorkspace();
  const [purgeTarget, setPurgeTarget] = useState<WorkspaceSummary | null>(null);

  const [deleteTarget, setDeleteTarget] =
    useState<WorkspaceSummary | null>(null);
  const [archiveTarget, setArchiveTarget] =
    useState<WorkspaceSummary | null>(null);

  const deleteMutation = useDeleteWorkspace();
  const archiveMutation = useArchiveWorkspace();
  const unarchiveMutation = useUnarchiveWorkspace();

  const workspaces =
    tab === "active" ? activeWorkspaces ?? [] : archivedWorkspaces ?? [];
  const isLoading = tab === "active" ? activeLoading : archivedLoading;
  // A failed fetch used to fall through to "Create your first workspace"
  // (R-182).
  const isError = tab === "active" ? activeError : archivedError;

  // Hub sort + filter (7.5). Client-side: the payload is already the
  // full list, so there's nothing to gain from a round-trip.
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("updated");
  const shown = useMemo(() => {
    let list = workspaces;
    const q = query.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (w) =>
          w.title.toLowerCase().includes(q) ||
          (w.description ?? "").toLowerCase().includes(q) ||
          (w.member_names ?? []).some((n) => n.toLowerCase().includes(q))
      );
    }
    const contentOf = (w: WorkspaceSummary) =>
      Object.values(w.item_counts ?? {}).reduce((a, b) => a + b, 0) +
      w.conversation_count;
    return [...list].sort((a, b) => {
      switch (sort) {
        case "title":
          return a.title.localeCompare(b.title);
        case "created":
          return +new Date(b.created_at) - +new Date(a.created_at);
        case "content":
          return contentOf(b) - contentOf(a);
        default:
          return +new Date(b.updated_at) - +new Date(a.updated_at);
      }
    });
  }, [workspaces, query, sort]);

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteMutation.mutateAsync(deleteTarget.id);
      const title = deleteTarget.title;
      const id = deleteTarget.id;
      setDeleteTarget(null);
      toast.success(`"${title}" moved to Recently deleted.`, {
        action: {
          label: "Undo",
          onClick: () => restoreMutation.mutate(id),
        },
      });
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't delete the workspace."));
    }
  };

  const handlePurge = async () => {
    if (!purgeTarget) return;
    try {
      await deleteMutation.mutateAsync({ id: purgeTarget.id, permanent: true });
      setPurgeTarget(null);
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't delete the workspace."));
    }
  };

  const handleArchive = async () => {
    if (!archiveTarget) return;
    await archiveMutation.mutateAsync(archiveTarget.id);
    setArchiveTarget(null);
  };

  return (
    <>
      <TopNav
        title="Workspaces"
        subtitle="Project spaces — pages, boards, sheets, canvases, chats, and automations, with an AI that knows all of it"
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="primary"
              leftIcon={<Plus className="h-4 w-4" />}
              onClick={() => setWizardOpen(true)}
            >
              New workspace
            </Button>
          </div>
        }
      />
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-6xl px-6 py-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)]">
            <Tabs
              tab={tab}
              onChange={setTab}
              activeCount={activeWorkspaces?.length ?? 0}
              archivedCount={archivedWorkspaces?.length ?? 0}
            />
            <div className="flex items-center gap-2 pb-1.5">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter workspaces…"
                  className="w-44 rounded-md border border-[var(--border)] bg-[var(--surface)] py-1.5 pl-7 pr-2 text-xs text-[var(--text)] outline-none transition focus:border-[var(--highlight)]"
                />
              </div>
              <div className="relative">
                <ArrowUpDown className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value as SortKey)}
                  title="Sort workspaces"
                  className="appearance-none rounded-md border border-[var(--border)] bg-[var(--surface)] py-1.5 pl-7 pr-6 text-xs text-[var(--text)] outline-none transition focus:border-[var(--highlight)]"
                >
                  {(Object.keys(SORT_LABELS) as SortKey[]).map((k) => (
                    <option key={k} value={k}>
                      {SORT_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {isLoading ? (
            <div className="mt-10 text-sm text-[var(--text-muted)]">
              Loading workspaces...
            </div>
          ) : isError ? (
            <ErrorState>
              <span>Couldn&apos;t load your workspaces. </span>
              <button
                type="button"
                className="font-medium underline"
                onClick={() =>
                  void (tab === "active" ? refetchActive() : refetchArchived())
                }
              >
                Try again
              </button>
            </ErrorState>
          ) : workspaces.length === 0 ? (
            <EmptyState tab={tab} onNewWorkspace={() => setWizardOpen(true)} />
          ) : shown.length === 0 ? (
            <div className="mt-10 text-center text-sm text-[var(--text-muted)]">
              No workspace matches “{query}”.
            </div>
          ) : (
            <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {shown.map((p) => (
                <WorkspaceCard
                  key={p.id}
                  workspace={p}
                  onOpen={() => navigate(`/workspaces/${p.id}`)}
                  onDelete={() => setDeleteTarget(p)}
                  onArchive={
                    !p.archived_at ? () => setArchiveTarget(p) : undefined
                  }
                  onUnarchive={
                    p.archived_at
                      ? () => unarchiveMutation.mutate(p.id)
                      : undefined
                  }
                />
              ))}
            </div>
          )}

          {tab === "archived" && (trashed ?? []).length > 0 && (
            <section className="mt-10">
              <h2 className="text-sm font-semibold text-[var(--text)]">
                Recently deleted
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                Only you can see these. Each is deleted for good 30 days after
                you deleted it.
              </p>
              <ul className="mt-3 divide-y divide-[var(--border)] rounded-card border border-[var(--border)]">
                {(trashed ?? []).map((w) => (
                  <li
                    key={w.id}
                    className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{w.title}</div>
                      <div className="text-xs text-[var(--text-muted)]">
                        {daysLeftLabel(w.trashed_at)}
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
                      disabled={restoreMutation.isPending}
                      onClick={() =>
                        restoreMutation.mutate(w.id, {
                          onError: (err) =>
                            toast.error(
                              apiErrorMessage(err, "Couldn't restore the workspace.")
                            ),
                        })
                      }
                    >
                      Restore
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                      onClick={() => setPurgeTarget(w)}
                    >
                      Delete forever
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>

      <NewWorkspaceModal
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onCreated={(id) => navigate(`/workspaces/${id}`)}
      />

      <ConfirmDoubleModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        destructive
        pending={deleteMutation.isPending}
        firstTitle="Delete this workspace?"
        firstDescription={
          deleteTarget
            ? `"${deleteTarget.title}" moves to Recently deleted (in the Archive tab) and every member loses access. You can restore it for 30 days; after that ${WORKSPACE_DELETE_LOSES} are gone for good. Chats come back to whoever started them, and files stay in their owners' Drive.`
            : ""
        }
        firstConfirmLabel="Continue"
        secondTitle="Delete workspace"
        secondDescription={
          deleteTarget ? `Move "${deleteTarget.title}" to Recently deleted?` : ""
        }
        secondConfirmLabel="Delete workspace"
      />

      <ConfirmDoubleModal
        open={Boolean(purgeTarget)}
        onClose={() => setPurgeTarget(null)}
        onConfirm={handlePurge}
        destructive
        pending={deleteMutation.isPending}
        firstTitle="Delete forever?"
        firstDescription={
          purgeTarget
            ? `"${purgeTarget.title}" and ${WORKSPACE_DELETE_LOSES} will be deleted permanently. This can't be undone. Chats come back to whoever started them; files stay in their owners' Drive.`
            : ""
        }
        firstConfirmLabel="Continue"
        secondTitle="Delete permanently"
        secondDescription={
          purgeTarget
            ? `Type the workspace title to confirm permanent deletion of "${purgeTarget.title}".`
            : ""
        }
        typeToConfirm={purgeTarget?.title}
        secondConfirmLabel="Delete forever"
      />

      <ConfirmDoubleModal
        open={Boolean(archiveTarget)}
        onClose={() => setArchiveTarget(null)}
        onConfirm={handleArchive}
        pending={archiveMutation.isPending}
        firstTitle="Archive this workspace?"
        firstDescription={
          archiveTarget
            ? `"${archiveTarget.title}" will move to your archive. Conversations inside it stay readable; you can unarchive the workspace any time.`
            : ""
        }
        firstConfirmLabel="Continue"
        secondTitle="Confirm archive"
        secondDescription={
          archiveTarget ? `Archive "${archiveTarget.title}" now?` : ""
        }
        secondConfirmLabel="Archive workspace"
      />
    </>
  );
}

function Tabs({
  tab,
  onChange,
  activeCount,
  archivedCount,
}: {
  tab: Tab;
  onChange: (t: Tab) => void;
  activeCount: number;
  archivedCount: number;
}) {
  return (
    <div className="flex items-center gap-1" role="tablist" aria-label="Workspaces">
      <TabButton
        active={tab === "active"}
        onClick={() => onChange("active")}
        icon={<LayoutGrid className="h-3.5 w-3.5" />}
        label="Active"
        count={activeCount}
      />
      <TabButton
        active={tab === "archived"}
        onClick={() => onChange("archived")}
        icon={<Archive className="h-3.5 w-3.5" />}
        label="Archive"
        count={archivedCount}
      />
    </div>
  );
}

function TabButton({
  active,
  onClick,
  icon,
  label,
  count,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  count: number;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "relative -mb-px inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium transition",
        active
          ? "border-b-2 border-[var(--accent)] text-[var(--text)]"
          : "border-b-2 border-transparent text-[var(--text-muted)] hover:text-[var(--text)]"
      )}
    >
      {icon}
      {label}
      <span
        className={cn(
          "rounded-full px-1.5 text-[10px]",
          active
            ? "bg-[color-mix(in_srgb,var(--text)_9%,transparent)] text-[var(--accent-text)]"
            : "bg-[color-mix(in_srgb,var(--border)_40%,transparent)] text-[var(--text-muted)]"
        )}
      >
        {count}
      </span>
    </button>
  );
}

function EmptyState({
  tab,
  onNewWorkspace,
}: {
  tab: Tab;
  onNewWorkspace: () => void;
}) {
  if (tab === "archived") {
    return (
      <div className="mt-10 rounded-card border border-dashed border-[var(--border)] bg-[var(--surface)] p-10 text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--text)_7%,transparent)]">
          <Archive className="h-5 w-5 text-[var(--accent-text)]" />
        </div>
        <h2 className="text-lg font-semibold">Archive is empty</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-[var(--text-muted)]">
          Workspaces you archive end up here. Archive one from its detail page or
          the card action bar.
        </p>
      </div>
    );
  }

  return (
    <div className="mt-10 rounded-card border border-dashed border-[var(--border)] bg-[var(--surface)] p-10 text-center">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--text)_7%,transparent)]">
        <LayoutGrid className="h-5 w-5 text-[var(--accent-text)]" />
      </div>
      <h2 className="text-lg font-semibold">Create your first workspace</h2>
      <p className="mx-auto mt-2 max-w-md text-sm text-[var(--text-muted)]">
        A workspace is a project home: notes, boards, sheets, canvases, files,
        chats, and automations in one place — and every chat inside it
        understands the whole project.
      </p>
      <div className="mt-6">
        <Button
          variant="primary"
          leftIcon={<Plus className="h-4 w-4" />}
          onClick={onNewWorkspace}
        >
          New workspace
        </Button>
      </div>
    </div>
  );
}

function daysLeftLabel(trashedAt: string | null | undefined): string {
  if (!trashedAt) return "";
  const purgeAt = +new Date(trashedAt) + 30 * 86_400_000;
  const days = Math.max(0, Math.ceil((purgeAt - Date.now()) / 86_400_000));
  return days <= 1
    ? "Deleted for good within a day"
    : `Deleted for good in ${days} days`;
}
