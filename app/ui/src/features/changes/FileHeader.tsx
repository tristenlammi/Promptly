import { ChevronRight, Copy, ExternalLink, FileCode, FolderTree, MessageSquarePlus, MoreHorizontal, Undo2 } from "lucide-react";
import { memo } from "react";
import { Checkbox, DropdownMenu, IconButton, type MenuEntry } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { FileDiff } from "@/protocol";
import { ChangeMark, Counts } from "./FileList";

export interface FileActions {
  toggleCollapsed: (path: string) => void;
  toggleViewed: (f: FileDiff) => void;
  openInEditor: (f: FileDiff) => void;
  /** Shows the file in the Files panel, at its first changed line. */
  openInFiles: (f: FileDiff) => void;
  copyPath: (f: FileDiff) => void;
  copyPatch: (f: FileDiff) => void;
  noteOnFile: (f: FileDiff) => void;
  revertFile: (f: FileDiff) => void;
}

/** A file's bar above its diff: fold, name (a rename shows both names), counts, viewed, actions. */
export const FileHeader = memo(function FileHeader({
  file,
  collapsed,
  viewed,
  noteCount,
  revertDisabled,
  canRevert,
  actions,
  className,
}: {
  file: FileDiff;
  collapsed: boolean;
  viewed: boolean;
  noteCount: number;
  /** Why reverting is not possible now, if it is not. */
  revertDisabled: string | null;
  /** The scope has a saved point to revert to. */
  canRevert: boolean;
  actions: FileActions;
  className?: string;
}) {
  const items: MenuEntry[] = [
    { label: "Open in Files", icon: <FolderTree />, disabled: file.change === "deleted", onSelect: () => actions.openInFiles(file) },
    { label: "Open in editor", icon: <ExternalLink />, disabled: file.change === "deleted", onSelect: () => actions.openInEditor(file) },
    { label: "Copy path", icon: <Copy />, onSelect: () => actions.copyPath(file) },
    { label: "Copy patch", icon: <FileCode />, disabled: file.binary, onSelect: () => actions.copyPatch(file) },
    { label: "Add a note on this file", icon: <MessageSquarePlus />, onSelect: () => actions.noteOnFile(file) },
  ];
  if (canRevert)
    items.push({}, {
      label: revertDisabled ? `Revert this file (${revertDisabled})` : "Revert this file…",
      icon: <Undo2 />,
      danger: true,
      disabled: !!revertDisabled,
      onSelect: () => actions.revertFile(file),
    });
  const slash = file.path.lastIndexOf("/");
  return (
    <div
      className={cn(
        "flex h-[34px] items-center gap-1.5 border-y border-border bg-surface pl-1 pr-1.5 font-sans text-sm",
        className,
      )}
    >
      <button
        type="button"
        aria-expanded={!collapsed}
        aria-label={`${collapsed ? "Show" : "Hide"} the diff of ${file.path}`}
        onClick={() => actions.toggleCollapsed(file.path)}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm px-1 py-0.5 text-left hover:bg-hover focus-ring"
      >
        <ChevronRight className={cn("size-3.5 shrink-0 text-fg-subtle transition-transform", !collapsed && "rotate-90")} />
        <ChangeMark kind={file.change} />
        <span className={cn("min-w-0 truncate font-mono text-xs", viewed && "text-fg-subtle")} title={file.path}>
          {file.old_path ? (
            <>
              <span className="text-fg-subtle">{file.old_path}</span>
              <span className="px-1 text-fg-subtle">→</span>
            </>
          ) : null}
          {slash >= 0 ? <span className="text-fg-muted">{file.path.slice(0, slash + 1)}</span> : null}
          <span className="font-medium text-fg">{file.path.slice(slash + 1)}</span>
        </span>
        {file.binary ? <span className="shrink-0 text-2xs text-fg-subtle">binary</span> : <Counts added={file.added} removed={file.removed} />}
        {noteCount ? (
          <span className="shrink-0 rounded-sm bg-accent-soft px-1 text-2xs text-accent-text">
            {noteCount} note{noteCount === 1 ? "" : "s"}
          </span>
        ) : null}
      </button>
      <Checkbox
        checked={viewed}
        onChange={() => actions.toggleViewed(file)}
        label={<span className="text-xs text-fg-muted">Viewed</span>}
        className="shrink-0"
      />
      <DropdownMenu trigger={<IconButton size="sm" label={`Actions for ${file.path}`} icon={<MoreHorizontal />} />} items={items} />
    </div>
  );
});
