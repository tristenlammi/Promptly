import { Archive, ArchiveRestore, Trash2 } from "lucide-react";

import type { WorkspaceSummary } from "@/api/workspaces";
import { formatRelativeTime } from "@/components/files/helpers";
import { MenuButton } from "@/components/shared/Menu";
import { People } from "@/components/shared/People";
import { cn } from "@/utils/cn";

interface WorkspaceCardProps {
  workspace: WorkspaceSummary;
  onOpen: () => void;
  onDelete: () => void;
  onArchive?: () => void;
  onUnarchive?: () => void;
}

/** Card for a single workspace. Its name, what is in it, who is
 * in it, and the rest in a menu. */
export function WorkspaceCard({
  workspace,
  onOpen,
  onDelete,
  onArchive,
  onUnarchive,
}: WorkspaceCardProps) {
  const isArchived = Boolean(workspace.archived_at);
  // ``role`` may be absent on older cached payloads — default to
  // owner so the card still renders while TanStack refetches the
  // enriched shape.
  const isCollaborator = workspace.role === "collaborator";
  const stats = buildStats(workspace);
  const people = workspace.members ?? [];

  return (
    <div className={cn("group ui-card relative flex min-h-[132px] flex-col justify-between gap-4 p-4 transition-[box-shadow,border-color] hover:border-[var(--highlight)]", isArchived && "opacity-80")}>
      <button onClick={onOpen} className="absolute inset-0 rounded-[var(--r-card)]" aria-label={`Open ${workspace.title}`} />

      <div className="pointer-events-none relative flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[15px] font-semibold">{workspace.title}</h3>
          {workspace.description ? (
            <p className="ui-small mt-1 line-clamp-2">{workspace.description}</p>
          ) : isCollaborator && workspace.shared_by ? (
            <p className="ui-small mt-1">Shared by {workspace.shared_by.username}</p>
          ) : null}
        </div>
        {!isCollaborator && (
          <div className="pointer-events-auto -mr-2 -mt-1.5">
            <MenuButton
              label={`More about ${workspace.title}`}
              items={[
                isArchived && onUnarchive && { label: "Take out of the archive", icon: ArchiveRestore, onSelect: onUnarchive },
                !isArchived && onArchive && { label: "Archive", icon: Archive, onSelect: onArchive },
                { label: "Delete", icon: Trash2, danger: true, onSelect: onDelete },
              ]}
            />
          </div>
        )}
      </div>

      <div className="pointer-events-none relative flex items-end justify-between gap-3">
        <div className="ui-small min-w-0">
          <p className="truncate">{stats.length ? stats.map((s) => `${s.count} ${s.label}`).join(", ") : "Empty"}</p>
          <p className="truncate">Changed {formatRelativeTime(workspace.updated_at)}</p>
        </div>
        {people.length > 1 && (
          <span title={people.map((m) => m.username).join(", ")} className="flex-none">
            <People people={people.map((m) => ({ id: m.user_id, name: m.username, avatarUrl: m.avatar_url, color: m.avatar_color }))} />
          </span>
        )}
      </div>
    </div>
  );
}

/** Non-zero content stats for the card, most page-like kinds first.
 *  Chats come from ``conversation_count`` (not tree items); files from
 *  the pinned-file rollup. */
function buildStats(ws: WorkspaceSummary) {
  const counts = ws.item_counts ?? {};
  const defs = [
    { key: "note", one: "page", many: "pages" },
    { key: "board", one: "board", many: "boards" },
    { key: "sheet", one: "sheet", many: "sheets" },
    { key: "canvas", one: "whiteboard", many: "whiteboards" },
    { key: "task", one: "automation", many: "automations" },
  ] as const;
  const stats: { label: string; count: number }[] = [];
  for (const d of defs) {
    const n = counts[d.key] ?? 0;
    if (n > 0)
      stats.push({ label: n === 1 ? d.one : d.many, count: n });
  }
  if (ws.conversation_count > 0)
    stats.push({
      label: ws.conversation_count === 1 ? "chat" : "chats",
      count: ws.conversation_count,
    });
  if (ws.file_count > 0)
    stats.push({
      label: ws.file_count === 1 ? "file" : "files",
      count: ws.file_count,
    });
  return stats;
}
