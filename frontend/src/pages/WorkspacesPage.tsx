import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Archive,
  LayoutGrid,
  RotateCcw,
  Trash2,
} from "lucide-react";

import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { ConfirmDoubleModal } from "@/components/shared/ConfirmDoubleModal";
import { WorkspaceCard } from "@/components/workspaces/WorkspaceCard";
import { NewWorkspaceModal } from "@/components/workspaces/NewWorkspaceModal";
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
import { EmptyState } from "@/components/shared/EmptyState";
import { SearchField } from "@/components/shared/Field";
import { PageHeader } from "@/components/shared/PageHeader";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { WORKSPACE_DELETE_LOSES } from "@/components/workspaces/workspaceCopy";

type Tab = "active" | "archived";
type SortKey = "updated" | "created" | "title" | "content";

const SORT_LABELS: Record<SortKey, string> = {
  updated: "Changed last",
  created: "Made last",
  title: "By name",
  content: "Most in it",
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

  const handlePurge = async () => {
    if (!purgeTarget) return;
    try {
      await deleteMutation.mutateAsync({ id: purgeTarget.id, permanent: true });
      setPurgeTarget(null);
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't delete the workspace."));
    }
  };

  const archive = (w: WorkspaceSummary) =>
    archiveMutation.mutate(w.id, {
      onSuccess: () => toast.success(`"${w.title}" is in the archive.`, { action: { label: "Undo", onClick: () => unarchiveMutation.mutate(w.id) } }),
      onError: (err) => toast.error(apiErrorMessage(err, "Couldn't archive the workspace.")),
    });

  const remove = async (w: WorkspaceSummary) => {
    const ok = await confirm({
      title: `Delete "${w.title}"?`,
      message: `Everyone in it loses access. It stays in the Trash for 30 days, after that ${WORKSPACE_DELETE_LOSES} are gone. Chats go back to whoever started them, and files stay in their owners' Files.`,
      confirmLabel: "Delete workspace",
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteMutation.mutateAsync(w.id);
      toast.success(`"${w.title}" is in the Trash.`, { action: { label: "Undo", onClick: () => restoreMutation.mutate(w.id) } });
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't delete the workspace."));
    }
  };

  return (
    <>
      <PageHeader
        title="Workspaces"
        sections={[
          { value: "active", label: "Active" },
          { value: "archived", label: "Archive" },
        ]}
        section={tab}
        onSection={setTab}
        more={[
          { type: "label", label: "Order" },
          ...(Object.keys(SORT_LABELS) as SortKey[]).map((k) => ({ label: SORT_LABELS[k], checked: sort === k, onSelect: () => setSort(k) })),
        ]}
        action={{ label: "New workspace", onClick: () => setWizardOpen(true) }}
      />
      <div className="promptly-scroll flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-6xl px-4 pb-24 pt-2 md:px-5">
          {(workspaces.length > 6 || query) && <SearchField label="Find a workspace" value={query} onChange={setQuery} className="mb-4 max-w-xs" />}
          {isLoading ? (
            <SkeletonRows count={4} label="Loading your workspaces" />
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
            tab === "archived" ? (
              (trashed ?? []).length === 0 && <EmptyState icon={<Archive className="h-5 w-5" />} title="Nothing in the archive" description="A workspace you are done with can go here. Everything in it stays readable." />
            ) : (
              <EmptyState icon={<LayoutGrid className="h-5 w-5" />} title="A place for one project" description="Pages, boards, sheets, files and chats together, for you or shared. Every chat in it knows the rest." action={<Button onClick={() => setWizardOpen(true)}>New workspace</Button>} />
            )
          ) : shown.length === 0 ? (
            <div className="mt-10 text-center text-sm text-[var(--text-muted)]">
              No workspace matches “{query}”.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {shown.map((p) => (
                <WorkspaceCard
                  key={p.id}
                  workspace={p}
                  onOpen={() => navigate(`/workspaces/${p.id}`)}
                  onDelete={() => void remove(p)}
                  onArchive={
                    !p.archived_at ? () => archive(p) : undefined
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
            <section className={workspaces.length ? "mt-10" : ""}>
              <h2 className="text-[length:var(--t-title)] font-semibold">Trash</h2>
              <p className="ui-small mt-0.5">Only you see these. After 30 days they are gone.</p>
              <ul className="mt-3 divide-y divide-[var(--line)] rounded-[var(--r-card)] border border-[var(--border)] bg-[var(--card)]">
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
        open={Boolean(purgeTarget)}
        onClose={() => setPurgeTarget(null)}
        onConfirm={handlePurge}
        destructive
        pending={deleteMutation.isPending}
        firstTitle="Delete forever?"
        firstDescription={
          purgeTarget
            ? `"${purgeTarget.title}" and ${WORKSPACE_DELETE_LOSES} will be deleted permanently. This can't be undone. Chats come back to whoever started them; files stay in their owners' Files.`
            : ""
        }
        firstConfirmLabel="Continue"
        secondTitle="Delete forever"
        secondDescription={
          purgeTarget
            ? `Type the workspace title to delete it forever: "${purgeTarget.title}".`
            : ""
        }
        typeToConfirm={purgeTarget?.title}
        secondConfirmLabel="Delete forever"
      />

    </>
  );
}

function daysLeftLabel(trashedAt: string | null | undefined): string {
  if (!trashedAt) return "";
  const purgeAt = +new Date(trashedAt) + 30 * 86_400_000;
  const days = Math.max(0, Math.ceil((purgeAt - Date.now()) / 86_400_000));
  return days <= 1
    ? "Gone within a day"
    : `Gone in ${days} days`;
}
