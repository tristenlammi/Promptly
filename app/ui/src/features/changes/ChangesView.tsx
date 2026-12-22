import { Columns2, FileDiff as FileDiffIcon, GitCompareArrows, List, ListTree, RefreshCw, Rows3, Search, Undo2, WrapText, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Button, ConfirmDialog, EmptyState, ErrorState, IconButton, Input, SegmentedControl, SkeletonText, Tooltip } from "@/components/ui";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { useRegisterCommands } from "@/lib/commands";
import type { FileDiff, Turn, WorkspaceRef } from "@/protocol";
import { useGitStatus, useRunningTurn, useSettings, useThread, useThreadDetail, useThreadDetailStore } from "@/stores";
import { DiffPane, type DiffPaneApi } from "./DiffPane";
import { CoverageNote } from "./Coverage";
import { ChangeMark, Counts, FileList } from "./FileList";
import { isViewed as isViewedMark, setChangesPref, setScope, setViewed, useDiffMode, useListMode, useScope, useViewedStore, useWrap, viewedKey } from "./memory";
import { NotesTray, sendNotes } from "./NotesTray";
import { announceRevert, restore, restorePaths } from "./revert";
import { resolveScope, type ResolvedScope } from "./scope";
import { ScopePicker } from "./ScopePicker";
import { filterFiles, flatEntries, orderedFiles, treeEntries } from "./tree";
import { useChanges } from "./useChanges";

/** The panel is wide enough for the file list beside the diff. */
const WIDE = 720;
/** The diff area is wide enough for two sides. */
const SPLIT_MIN = 640;
const LIST_W = 250;

const EMPTY_TURNS: Turn[] = [];

function useTurns(threadId: string): Turn[] {
  const turnIds = useThreadDetailStore((s) => s.details[threadId]?.data?.turnIds);
  const turnsById = useThreadDetailStore((s) => s.details[threadId]?.data?.turns);
  return useMemo(() => (turnIds && turnsById ? turnIds.map((id) => turnsById[id]!).filter(Boolean) : EMPTY_TURNS), [turnIds, turnsById]);
}

function useBaseBranch(workspace: WorkspaceRef, isRepo: boolean | null, worktreeBase: string | null): string | null {
  const [branch, setBranch] = useState<string | null>(null);
  useEffect(() => {
    if (!isRepo || worktreeBase) return;
    let cancelled = false;
    call("git.branches", { workspace })
      .then((r) => !cancelled && setBranch(r.default_branch ?? null))
      .catch(() => {
        // Without it, "Against <branch>" says the branch isn't known.
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, isRepo, worktreeBase]);
  return worktreeBase ?? branch;
}

function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

/** The Changes panel for one thread. */
export function ChangesView({ threadId }: { threadId: string }) {
  const detail = useThreadDetail(threadId);
  const thread = useThread(threadId);
  const turns = useTurns(threadId);
  const running = useRunningTurn(threadId);
  const settings = useSettings();
  const workspace = useMemo<WorkspaceRef>(() => ({ kind: "thread", thread_id: threadId }), [threadId]);
  const alsoWorkspace = useMemo<WorkspaceRef | null>(
    () => (thread && thread.workspace.kind === "local" ? { kind: "project", project_id: thread.project_id } : null),
    [thread],
  );
  const git = useGitStatus(workspace);
  const isRepo = git?.git ? git.git.is_repo : null;
  const baseBranch = useBaseBranch(workspace, isRepo, thread?.workspace.base_branch ?? null);

  const scope = useScope(threadId);
  const resolved = useMemo(() => resolveScope(scope, { turns, isRepo, baseBranch }), [scope, turns, isRepo, baseBranch]);
  const data = useChanges({ threadId, scope: resolved, workspace, alsoWorkspace, runningTurnId: running?.id ?? null });

  const rootRef = useRef<HTMLDivElement>(null);
  const width = useWidth(rootRef);
  const wide = width >= WIDE;
  const diffWidth = wide ? width - LIST_W : width;
  const splitFits = diffWidth >= SPLIT_MIN || width === 0;

  const diffModePref = useDiffMode();
  const diffMode = diffModePref === "split" && splitFits ? "split" : "unified";
  const listMode = useListMode();
  const wrap = useWrap();

  // ---- Files: filter, order, viewed ----
  const [filter, setFilter] = useState("");
  const filterRef = useRef<HTMLInputElement>(null);
  const [collapsedDirs, setCollapsedDirs] = useState<ReadonlySet<string>>(new Set());
  const allFiles = data.files;
  const shown = useMemo(() => filterFiles(allFiles ?? [], filter), [allFiles, filter]);
  const entries = useMemo(() => (listMode === "tree" ? treeEntries(shown, collapsedDirs) : flatEntries(shown)), [listMode, shown, collapsedDirs]);
  const diffFiles = useMemo(() => orderedFiles(listMode === "tree" ? treeEntries(shown, new Set()) : flatEntries(shown)), [listMode, shown]);
  const marks = useViewedStore((s) => s.marks);
  const byPath = useMemo(() => new Map((allFiles ?? []).map((f) => [f.path, f])), [allFiles]);
  const isViewed = useCallback(
    (path: string) => {
      const f = byPath.get(path);
      return !!f && isViewedMark(marks, viewedKey(threadId, resolved.key, path), f);
    },
    [byPath, marks, threadId, resolved.key],
  );
  const toggleViewed = useCallback(
    (f: FileDiff) => setViewed(viewedKey(threadId, resolved.key, f.path), f, !isViewedMark(useViewedStore.getState().marks, viewedKey(threadId, resolved.key, f.path), f)),
    [threadId, resolved.key],
  );
  const totals = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const f of allFiles ?? []) {
      added += f.added;
      removed += f.removed;
    }
    return { added, removed, files: allFiles?.length ?? 0, viewed: (allFiles ?? []).filter((f) => isViewed(f.path)).length };
  }, [allFiles, isViewed]);

  const [active, setActive] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(true);
  const paneRef = useRef<DiffPaneApi>(null);
  const openFile = useCallback((path: string) => {
    setActive(path);
    paneRef.current?.scrollToFile(path);
  }, []);
  const toggleDir = useCallback((path: string, open?: boolean) => {
    setCollapsedDirs((s) => {
      const isOpen = !s.has(path);
      const want = open ?? !isOpen;
      if (want === isOpen) return s;
      const n = new Set(s);
      if (want) n.delete(path);
      else n.add(path);
      return n;
    });
  }, []);

  // ---- Revert ----
  const revertDisabled = running ? "wait for the turn to finish" : null;
  const [confirm, setConfirm] = useState<{ files: FileDiff[]; all: boolean } | null>(null);
  const checkpointScope = resolved.source === "checkpoints" ? resolved : null;
  const onRevertFile = useCallback((f: FileDiff) => setConfirm({ files: [f], all: false }), []);
  const doRevert = async () => {
    if (!confirm || !checkpointScope) return;
    const paths = confirm.all && checkpointScope.revertAllWholeWorkspace ? null : restorePaths(confirm.files);
    const result = await restore(threadId, checkpointScope.revertTo, paths);
    const what = confirm.all ? (paths === null ? "the thread's changes" : `${confirm.files.length} file${confirm.files.length === 1 ? "" : "s"}`) : confirm.files[0]!.path;
    announceRevert(threadId, result, what, paths, data.refresh);
    data.refresh();
  };

  useRegisterCommands(
    [
      { id: "changes.refresh", title: "Refresh changes", group: "Changes", run: () => data.refresh() },
      {
        id: "changes.toggleSplit",
        title: diffModePref === "split" ? "Show changes unified" : "Show changes side by side",
        group: "Changes",
        run: () => setChangesPref({ diffMode: diffModePref === "split" ? "unified" : "split" }),
      },
      { id: "changes.sendNotes", title: "Send review notes to the agent", group: "Changes", run: () => void sendNotes(threadId) },
    ],
    [data.refresh, diffModePref, threadId],
  );

  // ---- Drawing ----
  const toolbar = (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-1.5">
      <div className="min-w-0 shrink">
        <ScopePicker
          threadId={threadId}
          turns={turns}
          scope={scope}
          label={resolved.label}
          isRepo={isRepo}
          baseBranch={baseBranch}
          onChange={(s) => setScope(threadId, s)}
        />
      </div>
      {allFiles && allFiles.length ? (
        <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs text-fg-muted">
          <span>
            {totals.files} file{totals.files === 1 ? "" : "s"}
          </span>
          <Counts added={totals.added} removed={totals.removed} className="text-xs" />
        </span>
      ) : null}
      <span className="flex-1" />
      <IconButton
        size="sm"
        label={listMode === "tree" ? "Show files as a list" : "Show files as a tree"}
        icon={listMode === "tree" ? <ListTree /> : <List />}
        onClick={() => setChangesPref({ listMode: listMode === "tree" ? "flat" : "tree" })}
      />
      <SegmentedControl
        size="sm"
        aria-label="Diff layout"
        value={diffMode}
        onChange={(v) => setChangesPref({ diffMode: v })}
        segments={[
          { value: "unified", label: "", icon: <Rows3 />, "aria-label": "Unified" },
          { value: "split", label: "", icon: <Columns2 />, "aria-label": splitFits ? "Side by side" : "Side by side (widen the panel)", disabled: !splitFits },
        ]}
      />
      <IconButton
        size="sm"
        label={diffMode === "split" ? "Side by side always wraps" : wrap ? "Don't wrap lines" : "Wrap lines"}
        icon={<WrapText />}
        active={wrap || diffMode === "split"}
        disabled={diffMode === "split"}
        onClick={() => setChangesPref({ wrap: !wrap })}
      />
      <IconButton
        size="sm"
        label="Refresh"
        icon={<RefreshCw className={cn(data.refreshing && "animate-spin")} />}
        disabled={resolved.source === "none"}
        onClick={() => data.refresh()}
      />
    </div>
  );

  const status = (() => {
    if (detail.status === "loading" && !turns.length) return <SkeletonText className="p-3" />;
    if (resolved.source === "none") return <ScopeUnavailable resolved={resolved} isRepo={isRepo} threadId={threadId} />;
    if (data.status === "error") return <ErrorState compact message={data.error ?? "Couldn't load the changes."} onRetry={() => data.refresh()} />;
    if (!allFiles) return <SkeletonText className="p-3" />;
    if (!allFiles.length)
      return (
        <EmptyState
          compact
          icon={<FileDiffIcon />}
          title="Nothing changed"
          description={
            resolved.source === "git"
              ? resolved.against.kind === "head"
                ? "Everything in the folder is committed."
                : `This branch has nothing that ${resolved.label.replace(/^Against /, "")} doesn't.`
              : resolved.turnId
                ? "This turn didn't change any files."
                : "No files have changed since the thread's first turn."
          }
        />
      );
    return null;
  })();
  const body = status ? <div className="flex min-h-0 flex-1 flex-col justify-center overflow-auto">{status}</div> : (() => {
    if (!allFiles || resolved.source === "none") return null;
    const list = (
      <div className={cn("flex min-h-0 flex-col", wide ? "border-r border-border" : "border-b border-border")} style={wide ? { width: LIST_W } : undefined}>
        <div className="flex shrink-0 items-center gap-1 p-1.5">
          {!wide ? (
            <Button variant="ghost" size="sm" onClick={() => setListOpen((o) => !o)} aria-expanded={listOpen} className="shrink-0">
              Files
            </Button>
          ) : null}
          <Input
            ref={filterRef}
            size="sm"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && filter) {
                e.stopPropagation();
                setFilter("");
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                (e.currentTarget.closest("[data-changes-list]")?.querySelector("[role=tree],[role=listbox]") as HTMLElement | null)?.focus();
              }
            }}
            placeholder="Filter files"
            aria-label="Filter files"
            leading={<Search />}
            trailing={filter ? <IconButton size="xs" label="Clear the filter" icon={<X />} onClick={() => setFilter("")} /> : undefined}
            className="min-w-0 flex-1"
          />
          <span className="shrink-0 px-1 text-2xs tabular-nums text-fg-subtle" title="Files marked viewed">
            {totals.viewed}/{totals.files}
          </span>
        </div>
        {wide || listOpen ? (
          shown.length ? (
            <FileList
              entries={entries}
              mode={listMode}
              active={active}
              onActive={setActive}
              onOpen={openFile}
              onToggleDir={toggleDir}
              collapsedDirs={collapsedDirs}
              isViewed={isViewed}
              onToggleViewed={(p) => {
                const f = byPath.get(p);
                if (f) toggleViewed(f);
              }}
              onFocusFilter={() => filterRef.current?.focus()}
              className={cn("min-h-0 flex-1", !wide && "max-h-[30vh]")}
            />
          ) : (
            <p className="px-3 pb-2 text-xs text-fg-subtle">No files match.</p>
          )
        ) : null}
      </div>
    );
    return (
      <div className={cn("flex min-h-0 flex-1", wide ? "flex-row" : "flex-col")} data-changes-list>
        {list}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {running && resolved.live ? (
            <div className="shrink-0 border-b border-border-subtle bg-info-soft px-3 py-1 text-xs text-info-text">A turn is running: this updates as the agent works.</div>
          ) : null}
          <DiffPane
            apiRef={paneRef}
            threadId={threadId}
            scope={resolved}
            files={diffFiles}
            data={data}
            mode={diffMode}
            wrap={wrap}
            workspace={workspace}
            editor={settings?.editor ?? null}
            isViewed={isViewed}
            onToggleViewed={toggleViewed}
            revertDisabled={revertDisabled}
            onRevertFile={onRevertFile}
            onTopFile={setActive}
          />
        </div>
      </div>
    );
  })();

  const canRevertAll = !!checkpointScope && !!allFiles?.length;
  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col bg-canvas">
      {toolbar}
      {body}
      {checkpointScope ? (
        <CoverageNote threadId={threadId} ids={[checkpointScope.from, ...(checkpointScope.to.kind === "checkpoint" ? [checkpointScope.to.id] : [])]} />
      ) : null}
      {canRevertAll ? (
        <div className="flex h-8 shrink-0 items-center gap-2 border-t border-border-subtle px-2 text-xs text-fg-muted">
          <span className="min-w-0 flex-1 truncate">
            {checkpointScope.turnId ? "Changes of this turn" : "Changes since the thread began"}
          </span>
          <Tooltip content={revertDisabled ? "Wait for the turn to finish (or stop it) before reverting." : "Put these files back as they were"}>
            <span>
              <Button size="sm" variant="ghost" icon={<Undo2 />} disabled={!!revertDisabled} onClick={() => setConfirm({ files: allFiles!, all: true })}>
                Revert all
              </Button>
            </span>
          </Tooltip>
        </div>
      ) : null}
      <NotesTray threadId={threadId} onJump={openFile} />
      {checkpointScope ? (
        <ConfirmDialog
          open={!!confirm}
          onOpenChange={(o) => !o && setConfirm(null)}
          title={confirm?.all ? "Revert all these changes?" : "Revert this file?"}
          description={confirm ? revertSentence(confirm, checkpointScope) : undefined}
          confirmLabel={confirm?.all ? `Revert ${confirm.files.length} file${confirm.files.length === 1 ? "" : "s"}` : "Revert file"}
          destructive
          onConfirm={doRevert}
        >
          {confirm ? <FilesNamed files={confirm.files} /> : null}
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

function revertSentence(c: { files: FileDiff[]; all: boolean }, scope: Extract<ResolvedScope, { source: "checkpoints" }>): string {
  const when = scope.turnId ? `before ${scope.label.toLowerCase()}` : "before this thread's first turn";
  const later = scope.live ? "" : " Changes made to them after that turn are undone too.";
  if (c.all && scope.revertAllWholeWorkspace)
    return `The whole folder goes back to how it was ${when}: these ${c.files.length} file${c.files.length === 1 ? "" : "s"} change. You can undo it right after.`;
  return `${c.files.length === 1 ? "This file goes" : "These files go"} back to how ${c.files.length === 1 ? "it was" : "they were"} ${when}.${later} You can undo it right after.`;
}

function FilesNamed({ files }: { files: FileDiff[] }) {
  const shown = files.slice(0, 8);
  return (
    <ul className="flex flex-col gap-0.5 rounded-md border border-border-subtle bg-subtle px-2 py-1.5">
      {shown.map((f) => (
        <li key={f.path} className="flex items-center gap-1.5 font-mono text-xs">
          <ChangeMark kind={f.change} />
          <span className="min-w-0 flex-1 truncate">{f.old_path ? `${f.old_path} → ${f.path}` : f.path}</span>
          <Counts added={f.added} removed={f.removed} />
        </li>
      ))}
      {files.length > shown.length ? <li className="text-xs text-fg-subtle">and {files.length - shown.length} more</li> : null}
    </ul>
  );
}

function ScopeUnavailable({ resolved, isRepo, threadId }: { resolved: Extract<ResolvedScope, { source: "none" }>; isRepo: boolean | null; threadId: string }) {
  switch (resolved.reason) {
    case "no-checkpoints":
      return (
        <EmptyState
          compact
          icon={<FileDiffIcon />}
          title="No changes yet"
          description="A saved point is taken each time the agent starts a turn; what it changes shows here."
          action={
            isRepo ? (
              <Button size="sm" icon={<GitCompareArrows />} onClick={() => setScope(threadId, { kind: "git-head" })}>
                Show uncommitted changes
              </Button>
            ) : undefined
          }
        />
      );
    case "turn-gone":
      return (
        <EmptyState
          compact
          icon={<FileDiffIcon />}
          title="That turn isn't in this thread anymore"
          action={
            <Button size="sm" onClick={() => setScope(threadId, { kind: "thread" })}>
              Show the whole thread
            </Button>
          }
        />
      );
    case "not-repo":
      return <EmptyState compact icon={<GitCompareArrows />} title="Not a git repository" description="This folder isn't a git repository, so there is nothing to compare with git." />;
    default:
      return <EmptyState compact icon={<GitCompareArrows />} title="The default branch isn't known" description="The repository doesn't say which branch is its main one." />;
  }
}
