import { Minus, Plus, Undo2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Badge, Button, ConfirmDialog, IconButton } from "@/components/ui";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { putGitStatus } from "@/stores";
import { InlineDiff } from "./InlineDiff";
import { groupFiles, nameFiles, plural, rowKey, splitPath, statusOf, type Group, type Row } from "./lib";
import { useGit } from "./useGit";

const letterTone: Record<string, string> = {
  A: "text-success-text",
  U: "text-success-text",
  M: "text-warning-text",
  R: "text-info-text",
  D: "text-danger-text",
  "!": "text-danger-text",
};

interface Discard {
  paths: string[];
  /** "all" when it is every file of the group. */
  scope: "file" | "all";
  untracked: number;
}

export function ChangesList() {
  const { workspace, git, running, runToast } = useGit();
  const { staged, changes } = useMemo(() => groupFiles(git.files), [git.files]);
  const rows = useMemo(() => [...staged, ...changes], [staged, changes]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [tabKey, setTabKey] = useState<string | null>(null);
  const [discard, setDiscard] = useState<Discard | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const idle = !running;
  const focusAfter = useRef<string | null>(null);

  // After a keyboard stage or unstage the row moves to the other group: keep the focus on it.
  useEffect(() => {
    const key = focusAfter.current;
    if (!key) return;
    const el = Array.from(container.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []).find((n) => n.dataset.row === key);
    if (el) {
      focusAfter.current = null;
      el.focus();
    }
  }, [rows]);

  const stagePaths = (paths: string[]) =>
    runToast("stage", "Couldn't stage", async () => putGitStatus(await call("git.stage", { workspace, paths })));
  const unstagePaths = (paths: string[]) =>
    runToast("unstage", "Couldn't unstage", async () => putGitStatus(await call("git.unstage", { workspace, paths })));

  const askDiscard = (rowsToDrop: Row[], scope: Discard["scope"]) =>
    setDiscard({ paths: rowsToDrop.map((r) => r.file.path), scope, untracked: rowsToDrop.filter((r) => r.file.untracked).length });

  const toggle = (row: Row) => (row.group === "staged" ? unstagePaths([row.file.path]) : stagePaths([row.file.path]));

  const move = (from: HTMLElement, delta: number) => {
    const all = Array.from(container.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []);
    const next = all[all.indexOf(from) + delta];
    if (next) next.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-row]");
    if (!el || e.target !== el) return;
    const row = rows.find((r) => r.key === el.dataset.row);
    if (!row) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      move(el, e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === " " && idle) {
      e.preventDefault();
      focusAfter.current = rowKey(row.group === "staged" ? "changes" : "staged", row.file.path);
      void toggle(row);
    } else if (e.key === "Enter") {
      e.preventDefault();
      setOpenKey((k) => (k === row.key ? null : row.key));
    } else if (e.key === "Delete" && row.group === "changes" && idle) {
      e.preventDefault();
      askDiscard([row], "file");
    }
  };

  const renderRow = (row: Row, index: number) => {
    const { letter, word } = statusOf(row);
    const { dir, name } = splitPath(row.file.path);
    const open = openKey === row.key;
    const isTab = tabKey ? tabKey === row.key : index === 0 && row.key === rows[0]?.key;
    return (
      <li key={row.key} role="presentation">
        <div
          role="option"
          data-row={row.key}
          tabIndex={isTab ? 0 : -1}
          aria-label={`${row.file.path}, ${word}${row.group === "staged" ? ", staged" : ""}`}
          aria-selected={open}
          onFocus={() => setTabKey(row.key)}
          onClick={() => setOpenKey(open ? null : row.key)}
          className={cn(
            "group focus-ring flex h-7 cursor-default items-center gap-1.5 px-2 text-sm hover:bg-hover",
            open && "bg-active",
          )}
        >
          <span title={word} aria-hidden className={cn("w-3.5 shrink-0 text-center font-mono text-xs font-semibold", letterTone[letter])}>
            {letter}
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-xs" title={row.file.path}>
            <span className="text-fg-subtle">{dir}</span>
            {name}
          </span>
          {row.file.conflicted ? <Badge tone="danger">conflict</Badge> : null}
          {row.file.added || row.file.removed ? (
            <span className="shrink-0 font-mono text-2xs">
              <span className="text-diff-add-fg">+{row.file.added}</span> <span className="text-diff-del-fg">−{row.file.removed}</span>
            </span>
          ) : null}
          <span className="touch-shown flex shrink-0 items-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 group-focus:opacity-100" onClick={(e) => e.stopPropagation()}>
            {row.group === "changes" ? (
              <IconButton size="xs" tabIndex={-1} label={`Discard changes to ${row.file.path}`} icon={<Undo2 />} disabled={!idle} onClick={() => askDiscard([row], "file")} />
            ) : null}
            <IconButton
              size="xs"
              tabIndex={-1}
              label={`${row.group === "staged" ? "Unstage" : "Stage"} ${row.file.path}`}
              icon={row.group === "staged" ? <Minus /> : <Plus />}
              disabled={!idle}
              onClick={() => void toggle(row)}
            />
          </span>
        </div>
        {open ? (
          <InlineDiff
            workspace={workspace}
            path={row.file.path}
            group={row.group}
            sig={`${row.file.staged}${row.file.unstaged}${row.file.added}${row.file.removed}`}
            onClose={() => setOpenKey(null)}
          />
        ) : null}
      </li>
    );
  };

  const section = (group: Group, list: Row[], offset: number) => {
    if (!list.length) return null;
    const isStaged = group === "staged";
    const title = isStaged ? "Staged" : "Changes";
    return (
      <section aria-label={isStaged ? "Staged changes" : "Unstaged changes"} className="pb-1">
        <div className="sticky top-0 z-10 flex items-center gap-1.5 bg-canvas px-2 py-1">
          <h3 className="text-xs font-medium text-fg-muted">{title}</h3>
          <Badge>{list.length}</Badge>
          <span className="flex-1" />
          {isStaged ? (
            <Button size="sm" variant="ghost" disabled={!idle} loading={running === "unstage"} onClick={() => void unstagePaths(list.map((r) => r.file.path))}>
              Unstage all
            </Button>
          ) : (
            <>
              <Button size="sm" variant="ghost" disabled={!idle} onClick={() => askDiscard(list, "all")}>
                Discard all…
              </Button>
              <Button size="sm" variant="ghost" disabled={!idle} loading={running === "stage"} onClick={() => void stagePaths(list.map((r) => r.file.path))}>
                Stage all
              </Button>
            </>
          )}
        </div>
        <ul role="listbox" aria-label={title}>{list.map((r, i) => renderRow(r, offset + i))}</ul>
      </section>
    );
  };

  if (rows.length === 0) return <p className="px-3 py-4 text-sm text-fg-subtle">No changes. Everything is committed.</p>;

  return (
    <div ref={container} onKeyDown={onKeyDown} className="py-1">
      {section("staged", staged, 0)}
      {section("changes", changes, staged.length)}
      <ConfirmDialog
        open={!!discard}
        onOpenChange={(o) => !o && setDiscard(null)}
        destructive
        title={discard?.scope === "all" ? `Discard changes to ${plural(discard.paths.length, "file")}?` : "Discard changes?"}
        description={
          discard?.untracked
            ? "This throws away the changes below and deletes the new files. It cannot be undone."
            : "This throws away the changes below. It cannot be undone."
        }
        confirmLabel={discard && discard.paths.length > 1 ? `Discard ${discard.paths.length} files` : "Discard"}
        onConfirm={async () => {
          if (!discard) return;
          putGitStatus(await call("git.discard", { workspace, paths: discard.paths }));
        }}
      >
        <ul className="max-h-40 overflow-y-auto rounded-md bg-subtle p-2 font-mono text-xs">
          {discard ? nameFiles(discard.paths).map((p) => <li key={p} className="truncate">{p}</li>) : null}
        </ul>
      </ConfirmDialog>
    </div>
  );
}
