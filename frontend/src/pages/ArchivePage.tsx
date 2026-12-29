import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Archive, MessageSquare, Search, Trash2 } from "lucide-react";

import type { ConversationSummary } from "@/api/types";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { SearchField } from "@/components/shared/Field";
import { MenuButton } from "@/components/shared/Menu";
import { PageHeader } from "@/components/shared/PageHeader";
import {
  useArchivedConversationsQuery,
  useDeleteConversation,
  useUnarchiveConversation,
} from "@/hooks/useConversations";
import { toast } from "@/store/toastStore";
import { cn } from "@/utils/cn";
import { SkeletonRows } from "@/components/shared/Skeleton";

/**
 * Dedicated Archive page. Lists chats the user has archived (hidden from
 * the sidebar + global search) and lets them read, restore, or
 * permanently delete each one. Permanent deletion is intentionally
 * gated behind a confirm dialog and only reachable from here — the
 * sidebar's per-row action is the reversible Archive, never a hard
 * delete.
 */
export function ArchivePage() {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  // Searched on the server (titles), so it covers the whole archive, not
  // just what has loaded; debounced so typing doesn't fire per keystroke.
  const [search, setSearch] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setSearch(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);
  const { data, isLoading, hasNextPage, fetchNextPage, isFetchingNextPage } =
    useArchivedConversationsQuery(search);
  const unarchive = useUnarchiveConversation();
  const remove = useDeleteConversation();
  // Track which row is mid-action so we can disable just that row.
  const [busyId, setBusyId] = useState<string | null>(null);

  const filtered = useMemo(() => data?.pages.flat() ?? [], [data]);

  const handleRestore = async (conv: ConversationSummary) => {
    setBusyId(conv.id);
    try {
      await unarchive.mutateAsync(conv.id);
      toast.success("Back in your chats");
    } catch {
      toast.error("Couldn't restore this chat. Try again.");
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteForever = async (conv: ConversationSummary) => {
    const title = conv.title?.trim() || "Untitled chat";
    const ok = await confirm({
      title: "Delete forever?",
      message: `“${title}” and everything said in it goes for good.`,
      confirmLabel: "Delete forever",
      danger: true,
    });
    if (!ok) return;
    setBusyId(conv.id);
    try {
      await remove.mutateAsync(conv.id);
      toast.success("Deleted");
    } catch {
      toast.error("Couldn't delete this chat. Try again.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <PageHeader
        title="Archived chats"
        onBack={() => navigate("/chat")}
        backLabel="Back to Chats"
        end={(filtered.length > 0 || !!query) && <SearchField value={query} onChange={setQuery} label="Search archived chats" placeholder="Search" className="w-44 sm:w-64" />}
      />

      <div className="promptly-scroll flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-6 py-6">
          {isLoading && (
            <SkeletonRows count={3} label="Loading" />
          )}

          {!isLoading && !search && filtered.length === 0 && (
            <EmptyState
              icon={<Archive className="h-5 w-5" />}
              title="No archived chats"
              description="Archive a chat and it shows up here. You can bring it back anytime."
            />
          )}

          {!isLoading && !!search && filtered.length === 0 && (
            <EmptyState
              icon={<Search className="h-5 w-5" />}
              title="No matches"
              description={`Nothing archived matches "${query.trim()}".`}
            />
          )}

          {filtered.length > 0 && (
            <ul className="ui-card divide-y divide-[var(--line)] overflow-hidden !p-0">
              {filtered.map((conv) => (
                <ArchiveRow
                  key={conv.id}
                  conv={conv}
                  busy={busyId === conv.id}
                  onOpen={() => navigate(`/chat/${conv.id}`)}
                  onRestore={() => void handleRestore(conv)}
                  onDeleteForever={() => void handleDeleteForever(conv)}
                />
              ))}
            </ul>
          )}

          {hasNextPage && (
            <div className="mt-3 flex justify-center">
              <button
                type="button"
                onClick={() => void fetchNextPage()}
                disabled={isFetchingNextPage}
                className="ui-btn" data-variant="secondary"
              >
                {isFetchingNextPage ? "Loading…" : "Show more"}
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function ArchiveRow({
  conv,
  busy,
  onOpen,
  onRestore,
  onDeleteForever,
}: {
  conv: ConversationSummary;
  busy: boolean;
  onOpen: () => void;
  onRestore: () => void;
  onDeleteForever: () => void;
}) {
  const title = conv.title?.trim() || "Untitled chat";
  return (
    <li
      className={cn(
        "group flex items-center gap-3 px-3 py-2.5 transition",
        busy ? "opacity-60" : "hover:bg-[var(--hover)]"
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        title="Open chat"
      >
        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[color-mix(in_srgb,var(--text)_7%,transparent)] text-[var(--text-muted)]">
          <MessageSquare className="h-3.5 w-3.5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-[var(--text)]">
            {title}
          </span>
          <span className="block truncate text-xs text-[var(--text-muted)]">
            Archived {formatRelative(conv.archived_at)}
          </span>
        </span>
      </button>

      <div className="flex shrink-0 items-center gap-1">
        <Button size="sm" onClick={onRestore} disabled={busy}>
          Restore
        </Button>
        <MenuButton label={`More for ${title}`} items={[{ label: "Delete forever", icon: Trash2, danger: true, disabled: busy, onSelect: onDeleteForever }]} />
      </div>
    </li>
  );
}

function formatRelative(iso: string | null | undefined): string {
  if (!iso) return "recently";
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "recently";
  const diff = Date.now() - then;
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}
