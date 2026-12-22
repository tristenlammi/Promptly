import { useThreadRoot } from "../model/root";
import { ChevronRight, Copy, FileMinus, FilePen, FilePlus, FileSymlink, FileDiff as FileDiffIcon } from "lucide-react";
import { DiffView, IconButton, Spinner } from "@/components/ui";
import { cn } from "@/lib/cn";
import { plural, withinFolder } from "@/lib/format";
import type { ChangeKind, FileDiff, Item } from "@/protocol";
import { copyText, revealFile } from "../model/actions";
import { FILE_DIFF_DEFAULT, fileKey, useExpanded } from "../model/collapse";
import { summarizeChanges } from "../model/describe";
import { Inset, RowActions } from "../parts/RowShell";

type Kind = Extract<Item["kind"], { type: "file_change" }>;

const KIND_ICON: Record<ChangeKind, typeof FilePen> = {
  added: FilePlus,
  modified: FilePen,
  deleted: FileMinus,
  renamed: FileSymlink,
};

const KIND_WORD: Record<ChangeKind, string | null> = {
  added: "new",
  modified: null,
  deleted: "deleted",
  renamed: "renamed",
};

/** +a −r in the diff colours. */
export function LineCounts({ added, removed, className }: { added: number; removed: number; className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums", className)}>
      <span className="text-diff-add-fg">+{added}</span>
      <span className="text-diff-del-fg">−{removed}</span>
    </span>
  );
}

/** Files changed in one step: a line per file that opens to its diff. */
export function FileChange({ item }: { item: Item }) {
  const k = item.kind as Kind;
  const running = item.status === "in_progress";
  if (!k.changes.length) {
    return (
      <div className="flex h-7 items-center gap-2 px-1.5 text-sm text-fg-subtle">
        <span className="flex size-4 items-center justify-center">
          {running ? <Spinner size="xs" label="Editing" /> : <FilePen className="size-3.5" />}
        </span>
        <span className={running ? "pp-shimmer-text" : undefined}>{running ? "Editing files" : "No files changed"}</span>
      </div>
    );
  }
  const total = summarizeChanges([k.changes]);
  return (
    <div className="min-w-0">
      {k.changes.length > 1 ? (
        <div className="flex h-7 items-center gap-2 px-1.5 text-sm text-fg-muted">
          <span className="flex size-4 items-center justify-center text-fg-subtle">
            {running ? <Spinner size="xs" label="Editing" /> : <FileDiffIcon className="size-3.5" />}
          </span>
          <span className="flex-1">{`${running ? "Editing" : "Edited"} ${plural(total.files, "file")}`}</span>
          <LineCounts added={total.added} removed={total.removed} />
          <span className="size-3.5" aria-hidden />
        </div>
      ) : null}
      <div className={cn(k.changes.length > 1 && "ml-[22px] border-l border-border-subtle pl-1")}>
        {k.changes.map((c) => (
          <FileRow key={c.path} item={item} change={c} />
        ))}
      </div>
    </div>
  );
}

function FileRow({ item, change: c }: { item: Item; change: FileDiff }) {
  const [open, toggle] = useExpanded(fileKey(item.id, c.path), FILE_DIFF_DEFAULT);
  const root = useThreadRoot(item.thread_id);
  const Icon = KIND_ICON[c.change];
  const word = KIND_WORD[c.change];
  return (
    <div className="group/row min-w-0">
      <div className="relative flex min-w-0 items-center">
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${c.path}: ${c.change}, ${c.added} added, ${c.removed} removed`}
          onClick={toggle}
          className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-sm transition-colors duration-100 hover:bg-hover focus-ring"
        >
          <Icon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0",
              c.change === "added" ? "text-success-text" : c.change === "deleted" ? "text-danger-text" : "text-fg-subtle",
            )}
          />
          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-mono text-[12px] text-fg">
            {c.old_path ? (
              <span className="truncate text-fg-subtle">
                {c.old_path} <span aria-hidden>→</span>{" "}
              </span>
            ) : null}
            <span className={cn("truncate", c.change === "deleted" && "line-through decoration-fg-subtle")}>{withinFolder(c.path, root)}</span>
            {word ? <span className="shrink-0 font-sans text-xs text-fg-subtle">{word}</span> : null}
          </span>
          {c.binary ? <span className="text-xs text-fg-subtle">binary</span> : <LineCounts added={c.added} removed={c.removed} />}
          <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-fg-subtle transition-transform duration-150", open && "rotate-90")} />
        </button>
        <RowActions>
          {c.change !== "deleted" ? (
            <IconButton size="xs" label="Open in Files" icon={<FilePen />} onClick={() => revealFile({ threadId: item.thread_id, path: c.path })} />
          ) : null}
          {c.patch ? <IconButton size="xs" label="Copy diff" icon={<Copy />} onClick={() => void copyText(c.patch ?? "", "Diff copied")} /> : null}
        </RowActions>
      </div>
      {open ? (
        <div className="mt-1 mb-1.5 ml-[30px] min-w-0">
          <Inset className="bg-surface">
            {c.patch ? (
              <DiffView patch={c.patch} path={c.path} maxHeight="420px" />
            ) : (
              <div className="px-3 py-2 text-xs text-fg-subtle italic">
                {c.binary ? "A binary file: no text diff to show." : "The diff is too large to show here. Open the Changes panel for it."}
              </div>
            )}
          </Inset>
        </div>
      ) : null}
    </div>
  );
}
