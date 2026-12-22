import { writeClipboard } from "@/lib/clipboard";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type Ref } from "react";
import { Button, Spinner, toast } from "@/components/ui";
import { runCommand } from "@/lib/commands";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { FileDiff, WorkspaceRef } from "@/protocol";
import { codeLineHeight, codeSizeVars, useCodeFontSize } from "@/components/ui/code/fontSize";
import { colourPatch, colourText, parseCached, rowTokens, type FileColours } from "@/components/ui/diff/colours";
import { GapLine, MetaLine, SplitLine, UnifiedLine, type GutterHandlers } from "@/components/ui/diff/DiffRows";
import type { Tok } from "@/components/ui/diff/pieces";
import { buildRows, expandGap, lineIdsBetween, pairRows, type GapExpansion, type GapRow, type LineRow, type MetaRow, type Row, type SplitRow } from "@/components/ui/diff/rows";
import { FileHeader, type FileActions } from "./FileHeader";
import { ImageView, isImagePath } from "./ImageView";
import type { DiffMode } from "./memory";
import { NoteCard, NoteComposer } from "./NoteRows";
import { addNote, describeLines, useNotes, type Note } from "./notes";
import type { ResolvedScope } from "./scope";
import type { ChangesData } from "./useChanges";

type Diffable = Extract<ResolvedScope, { source: "checkpoints" | "git" }>;

/** A patch longer than this is not drawn (the person can open the file instead). */
const MAX_PATCH_CHARS = 8_000_000;

/** One row of the virtual list across every file. */
type VRow =
  | { t: "file"; f: FileDiff; key: string }
  | { t: "msg"; f: FileDiff; key: string; text: string; retry?: boolean; loading?: boolean; open?: boolean }
  | { t: "image"; f: FileDiff; key: string }
  | { t: "u"; f: FileDiff; key: string; row: Row }
  | { t: "s"; f: FileDiff; key: string; row: SplitRow }
  | { t: "note"; f: FileDiff; key: string; note: Note; detached: boolean }
  | { t: "composer"; f: FileDiff; key: string; where: string }
  | { t: "end"; f: FileDiff; key: string };

interface Selection {
  path: string;
  anchor: string;
  focus: string;
  dragging: boolean;
  composing: boolean;
  draft: string;
  /** A note on the whole file, not on lines. */
  wholeFile: boolean;
}

interface FileModel {
  patch: string;
  lines: string[] | null;
  exp: Record<string, GapExpansion> | undefined;
  canExpand: boolean;
  rows: Row[];
  split: SplitRow[] | null;
  maxChars: number;
  maxNo: number;
}

export interface DiffPaneApi {
  scrollToFile: (path: string) => void;
  noteOnFile: (path: string) => void;
}

const ESTIMATE: Record<Exclude<VRow["t"], "u" | "s">, number> = { file: 34, msg: 36, image: 240, note: 52, composer: 120, end: 12 };

function canExpandFile(f: FileDiff) {
  return !f.binary && f.change !== "added" && f.change !== "deleted";
}

function textWidth(s: string): number {
  let n = s.length;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 9) n += 3;
  return n;
}

/**
 * Every file's diff in one virtual list: each file's bar, then its rows (fetched when the file
 * comes into view), notes under the lines they are about, and the box for a new note.
 */
export function DiffPane({
  threadId,
  scope,
  files,
  data,
  mode,
  wrap,
  workspace,
  editor,
  isViewed,
  onToggleViewed,
  revertDisabled,
  onRevertFile,
  onTopFile,
  apiRef,
}: {
  threadId: string;
  scope: Diffable;
  files: FileDiff[];
  data: ChangesData;
  mode: DiffMode;
  wrap: boolean;
  workspace: WorkspaceRef;
  editor: string | null;
  isViewed: (path: string) => boolean;
  onToggleViewed: (f: FileDiff) => void;
  revertDisabled: string | null;
  onRevertFile: (f: FileDiff) => void;
  onTopFile?: (path: string) => void;
  apiRef?: Ref<DiffPaneApi>;
}) {
  const notes = useNotes(threadId);
  const codeSize = useCodeFontSize();
  const lineH = codeLineHeight(codeSize);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  /** Viewed files the person opened again anyway. */
  const [reopened, setReopened] = useState<ReadonlySet<string>>(new Set());
  const [expansions, setExpansions] = useState<Record<string, Record<string, GapExpansion>>>({});
  const [colours, setColours] = useState<Record<string, FileColours | undefined>>({});
  const [fileTokens, setFileTokens] = useState<Record<string, { lines: string[]; tokens: Tok[][] | null } | undefined>>({});
  const [sel, setSel] = useState<Selection | null>(null);
  const selRef = useRef(sel);
  selRef.current = sel;

  // Folds, colours and the selection belong to one scope.
  const [scopeKey, setScopeKey] = useState(scope.key);
  if (scopeKey !== scope.key) {
    setScopeKey(scope.key);
    setExpansions({});
    setSel(null);
    setFileTokens({});
  }

  const isCollapsed = useCallback((p: string) => collapsed.has(p) || (isViewed(p) && !reopened.has(p)), [collapsed, isViewed, reopened]);

  // ---- Per-file rows, rebuilt only when their inputs change ----
  const models = useRef(new Map<string, FileModel>());
  const modelFor = useCallback(
    (f: FileDiff, patch: string): FileModel => {
      const lines = data.texts[f.path]?.lines ?? null;
      const exp = expansions[f.path];
      const canExpand = canExpandFile(f);
      const prev = models.current.get(f.path);
      const wantSplit = mode === "split";
      if (prev && prev.patch === patch && prev.lines === lines && prev.exp === exp && prev.canExpand === canExpand && !!prev.split === wantSplit) return prev;
      const rows = buildRows(parseCached(patch), { fileLines: lines, canExpand, expanded: exp ?? {} });
      let maxChars = 0;
      let maxNo = 0;
      for (const r of rows) {
        if (r.type !== "line") continue;
        maxChars = Math.max(maxChars, textWidth(r.text));
        maxNo = Math.max(maxNo, r.oldNo ?? 0, r.newNo ?? 0);
      }
      const m: FileModel = { patch, lines, exp, canExpand, rows, split: wantSplit ? pairRows(rows) : null, maxChars, maxNo };
      models.current.set(f.path, m);
      return m;
    },
    [data.texts, expansions, mode],
  );

  // ---- The virtual rows ----
  const { vrows, headerIndex, maxChars, maxNo } = useMemo(() => {
    const out: VRow[] = [];
    const headerIndex = new Map<string, number>();
    let maxChars = 0;
    let maxNo = 0;
    const live = new Set<string>();
    for (const f of files) {
      live.add(f.path);
      headerIndex.set(f.path, out.length);
      out.push({ t: "file", f, key: `f:${f.path}` });
      if (isCollapsed(f.path)) {
        out.push({ t: "end", f, key: `e:${f.path}` });
        continue;
      }
      const fileNotes = notes.filter((n) => n.path === f.path);
      const composing = sel && sel.path === f.path && sel.composing ? sel : null;
      const pe = data.patches[f.path];
      const pushFileLevel = (lineIdsShown: Set<string> | null) => {
        for (const n of fileNotes) {
          const anchored = n.lineIds.length > 0 && lineIdsShown?.has(n.lineIds[n.lineIds.length - 1]!);
          if (!anchored) out.push({ t: "note", f, key: `n:${n.id}`, note: n, detached: n.lineIds.length > 0 });
        }
        if (composing?.wholeFile) out.push({ t: "composer", f, key: `c:${f.path}`, where: "" });
      };
      const patch = pe?.diff?.patch ?? null;
      if (f.binary) {
        pushFileLevel(null);
        if (isImagePath(f.path)) out.push({ t: "image", f, key: `i:${f.path}` });
        else out.push({ t: "msg", f, key: `m:${f.path}`, text: "A binary file. Its contents aren't shown." });
      } else if (!pe || (pe.status === "loading" && !pe.diff)) {
        pushFileLevel(null);
        out.push({ t: "msg", f, key: `m:${f.path}`, text: "Loading the diff…", loading: true });
      } else if (pe.status === "error") {
        pushFileLevel(null);
        out.push({ t: "msg", f, key: `m:${f.path}`, text: pe.error ?? "Couldn't load this diff.", retry: true });
      } else if (!patch || patch.length > MAX_PATCH_CHARS) {
        pushFileLevel(null);
        const text =
          f.change === "renamed" && f.added + f.removed === 0
            ? "Renamed. Nothing inside it changed."
            : f.added + f.removed === 0
              ? f.change === "added"
                ? "An empty file."
                : "Nothing to show: only the file's mode or line endings changed."
              : "This diff is too large to show here.";
        out.push({ t: "msg", f, key: `m:${f.path}`, text, open: f.added + f.removed > 0 && f.change !== "deleted" });
      } else {
        const m = modelFor(f, patch);
        maxChars = Math.max(maxChars, m.maxChars);
        maxNo = Math.max(maxNo, m.maxNo);
        const shownIds = new Set<string>();
        for (const r of m.rows) if (r.type === "line") shownIds.add(r.id);
        pushFileLevel(shownIds);
        const after = new Map<string, Note[]>();
        for (const n of fileNotes) {
          const last = n.lineIds[n.lineIds.length - 1];
          if (last && shownIds.has(last)) after.set(last, [...(after.get(last) ?? []), n]);
        }
        let composerAfter: string | null = null;
        if (composing && !composing.wholeFile) {
          const ids = lineIdsBetween(m.rows, composing.anchor, composing.focus);
          composerAfter = ids[ids.length - 1] ?? null;
        }
        const where = composerAfter && composing ? describeLines(selectedLines(m.rows, composing)).where : "";
        const tail = (id: string | null | undefined) => {
          if (!id) return;
          for (const n of after.get(id) ?? []) out.push({ t: "note", f, key: `n:${n.id}`, note: n, detached: false });
          if (composerAfter === id) out.push({ t: "composer", f, key: `c:${f.path}`, where });
        };
        if (m.split) {
          m.split.forEach((r, i) => {
            out.push({ t: "s", f, key: `s:${f.path}:${i}`, row: r });
            if (r.type === "pair") {
              if (r.left && r.left !== r.right) tail(r.left.id);
              tail(r.right?.id ?? (r.left === r.right ? r.left?.id : null));
            }
          });
        } else {
          m.rows.forEach((r, i) => {
            out.push({ t: "u", f, key: `u:${f.path}:${r.type === "line" ? r.id : r.type === "gap" ? r.key : i}`, row: r });
            if (r.type === "line") tail(r.id);
          });
        }
      }
      out.push({ t: "end", f, key: `e:${f.path}` });
    }
    for (const p of models.current.keys()) if (!live.has(p)) models.current.delete(p);
    return { vrows: out, headerIndex, maxChars, maxNo };
  }, [files, isCollapsed, notes, sel, data.patches, modelFor]);

  // ---- The list ----
  const scrollRef = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: vrows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => {
      const t = vrows[i]?.t ?? "u";
      return t === "u" || t === "s" ? lineH : ESTIMATE[t];
    },
    getItemKey: (i) => vrows[i]?.key ?? i,
    overscan: 20,
    initialRect: { width: 600, height: 800 },
  });
  const [viewportW, setViewportW] = useState(0);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewportW(el.clientWidth));
    ro.observe(el);
    setViewportW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const items = v.getVirtualItems();
  const visiblePaths = useMemo(() => {
    const seen = new Set<string>();
    for (const it of items) {
      const r = vrows[it.index];
      if (r) seen.add(r.f.path);
    }
    return [...seen];
  }, [items, vrows]);
  const visibleKey = visiblePaths.join("\u0000");

  // Fetch the patches of the files in view (and colour them).
  const { ensurePatches, patches, texts, loadFileText } = data;
  useEffect(() => {
    const want = visiblePaths.filter((p) => {
      const f = files.find((x) => x.path === p);
      return f && !f.binary && !isCollapsed(p);
    });
    ensurePatches(want);
    // Folds that were open lose their text when the files move: read it again.
    for (const p of want) if (expansions[p] && !texts[p]) void loadFileText(p, verifyFrom(scope));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `visibleKey` stands for `visiblePaths`.
  }, [visibleKey, patches, texts, ensurePatches, isCollapsed, files, expansions, loadFileText, scope]);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      for (const p of visiblePaths) {
        const patch = patches[p]?.diff?.patch;
        if (patch && patch.length <= MAX_PATCH_CHARS && colours[p]?.patch !== patch)
          void colourPatch(p, patch).then((c) => !cancelled && setColours((s) => ({ ...s, [p]: c })));
        const lines = texts[p]?.lines;
        if (lines && fileTokens[p]?.lines !== lines)
          void colourText(p, lines).then((tk) => !cancelled && setFileTokens((s) => ({ ...s, [p]: { lines, tokens: tk } })));
      }
    }, 60);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `visibleKey` stands for `visiblePaths`.
  }, [visibleKey, patches, texts, colours, fileTokens]);

  // The file at the top, for the bar that stays there.
  const offset = v.scrollOffset ?? 0;
  const topItem = items.find((it) => it.end > offset) ?? items[0];
  const topFile = topItem ? vrows[topItem.index]?.f : undefined;
  const topHeaderStart = topFile ? (v.measurementsCache[headerIndex.get(topFile.path) ?? -1]?.start ?? 0) : 0;
  const showSticky = !!topFile && offset > topHeaderStart + 1;
  useEffect(() => {
    if (topFile) onTopFile?.(topFile.path);
  }, [topFile, onTopFile]);

  // ---- Notes: selecting lines from the gutter ----
  const rowsOf = useCallback((path: string): Row[] => models.current.get(path)?.rows ?? [], []);
  useEffect(() => {
    if (!sel?.dragging) return;
    const up = () => setSel((s) => (s && s.dragging ? { ...s, dragging: false, composing: true } : s));
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, [sel?.dragging]);

  const handlerCache = useRef(new Map<string, GutterHandlers>());
  const handlersFor = useCallback((path: string): GutterHandlers => {
    let h = handlerCache.current.get(path);
    if (!h) {
      h = {
        onGutterDown: (id: string, e: MouseEvent) => {
          if (e.button !== 0) return;
          e.preventDefault();
          const s = selRef.current;
          if (e.shiftKey && s && s.path === path && !s.wholeFile) setSel({ ...s, focus: id, dragging: false, composing: true });
          else setSel({ path, anchor: id, focus: id, dragging: true, composing: false, draft: s?.path === path ? s.draft : "", wholeFile: false });
        },
        onGutterEnter: (id: string) => {
          const s = selRef.current;
          if (s && s.dragging && s.path === path && s.focus !== id) setSel({ ...s, focus: id });
        },
      };
      handlerCache.current.set(path, h);
    }
    return h;
  }, []);

  const selectedIds = useMemo(() => {
    if (!sel || sel.wholeFile) return new Set<string>();
    return new Set(lineIdsBetween(rowsOf(sel.path), sel.anchor, sel.focus));
    // `vrows` changes when the rows do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, rowsOf, vrows]);
  const notedIds = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const n of notes) {
      let s = m.get(n.path);
      if (!s) m.set(n.path, (s = new Set()));
      for (const id of n.lineIds) s.add(id);
    }
    return m;
  }, [notes]);

  const addFromSelection = () => {
    if (!sel) return;
    const text = sel.draft.trim();
    if (!text) return;
    const where = sel.wholeFile ? { where: "", quoted: [], line: null, lineIds: [] } : describeLines(selectedLines(rowsOf(sel.path), sel));
    if (!addNote(threadId, { path: sel.path, text, ...where })) toast.warning("That's a lot of notes", { description: "Send these to the agent before adding more." });
    setSel(null);
  };

  // ---- File actions ----
  const actions: FileActions = useMemo(
    () => ({
      toggleCollapsed: (path) => {
        if (isCollapsed(path)) {
          setCollapsed((s) => without(s, path));
          if (isViewed(path)) setReopened((s) => new Set(s).add(path));
        } else {
          setCollapsed((s) => new Set(s).add(path));
          setReopened((s) => without(s, path));
        }
      },
      toggleViewed: (f) => {
        setReopened((s) => without(s, f.path));
        onToggleViewed(f);
      },
      openInFiles: (f) => {
        const line = firstNewLine(models.current.get(f.path)?.rows);
        runCommand("files.openFile", { workspace, path: f.path, ...(line ? { line } : {}) });
      },
      openInEditor: (f) => {
        const line = firstNewLine(models.current.get(f.path)?.rows);
        call("files.open", { workspace, path: f.path, line, with: "editor", editor }).catch((e) =>
          toast.error("Couldn't open the file", { description: errorMessage(e) }),
        );
      },
      copyPath: (f) => {
        void writeClipboard(f.path).then(
          () => toast("Path copied"),
          () => toast.error("Couldn't copy the path"),
        );
      },
      copyPatch: (f) => {
        void (async () => {
          const p = data.patches[f.path]?.diff?.patch ?? (await data.fetchPatch(f.path))?.patch;
          if (!p) return void toast.warning("There is no patch to copy for this file.");
          try {
            await writeClipboard(p);
            toast("Patch copied");
          } catch {
            toast.error("Couldn't copy the patch");
          }
        })();
      },
      noteOnFile: (f) => {
        setCollapsed((s) => without(s, f.path));
        if (isViewed(f.path)) setReopened((s) => new Set(s).add(f.path));
        setSel({ path: f.path, anchor: "", focus: "", dragging: false, composing: true, draft: "", wholeFile: true });
        const i = headerIndex.get(f.path);
        if (i !== undefined) v.scrollToIndex(i, { align: "start" });
      },
      revertFile: onRevertFile,
    }),
    [isCollapsed, isViewed, onToggleViewed, workspace, editor, data, onRevertFile, headerIndex, v],
  );

  useImperativeHandle(
    apiRef,
    () => ({
      scrollToFile: (path) => {
        if (isCollapsed(path)) {
          setCollapsed((s) => without(s, path));
          if (isViewed(path)) setReopened((s) => new Set(s).add(path));
        }
        const i = headerIndex.get(path);
        if (i !== undefined) v.scrollToIndex(i, { align: "start" });
      },
      noteOnFile: (path) => {
        const f = files.find((x) => x.path === path);
        if (f) actions.noteOnFile(f);
      },
    }),
    [headerIndex, v, isCollapsed, isViewed, files, actions],
  );

  const expand = (f: FileDiff, gap: GapRow, dir: "up" | "down" | "all") => {
    if (!gap.key.startsWith("c") && !data.texts[f.path]) void data.loadFileText(f.path, verifyFrom(scope));
    setExpansions((s) => ({ ...s, [f.path]: expandGap(s[f.path] ?? {}, gap.key, dir) }));
  };

  // ---- Drawing ----
  const digits = Math.max(2, String(maxNo).length);
  const numWidth = `calc(${digits}ch + 12px)`;
  const gutterWidth = mode === "split" ? numWidth : `calc(${digits * 2}ch + 24px + 16px)`;
  const noWrap = mode === "unified" && !wrap;
  const contentWidth = noWrap ? `max(100%, calc(${digits * 2 + maxChars}ch + 72px))` : "100%";
  const stickyStyle = { width: viewportW || "100%" };

  const renderRow = (r: VRow) => {
    switch (r.t) {
      case "file":
        return (
          <div className="sticky left-0" style={stickyStyle}>
            <FileHeader
              file={r.f}
              collapsed={isCollapsed(r.f.path)}
              viewed={isViewed(r.f.path)}
              noteCount={notes.filter((n) => n.path === r.f.path).length}
              revertDisabled={revertDisabled}
              canRevert={scope.source === "checkpoints"}
              actions={actions}
            />
          </div>
        );
      case "end":
        return <div className="h-3" />;
      case "msg":
        return (
          <div className="sticky left-0 flex items-center gap-2 px-3 py-2 text-xs text-fg-muted" style={stickyStyle}>
            {r.loading ? <Spinner size="sm" /> : null}
            <span>{r.text}</span>
            {r.retry ? (
              <Button size="sm" variant="ghost" onClick={() => void data.fetchPatch(r.f.path)}>
                Try again
              </Button>
            ) : null}
            {r.open ? (
              <Button size="sm" variant="ghost" onClick={() => actions.openInEditor(r.f)}>
                Open in editor
              </Button>
            ) : null}
          </div>
        );
      case "image":
        return (
          <div className="sticky left-0" style={stickyStyle}>
            <ImageView file={r.f} workspace={workspace} nowIsAfter={scope.live} />
          </div>
        );
      case "note":
        return (
          <div className="sticky left-0" style={stickyStyle}>
            <NoteCard threadId={threadId} note={r.note} detached={r.detached} />
          </div>
        );
      case "composer":
        return (
          <div className="sticky left-0" style={stickyStyle}>
            <NoteComposer
              where={r.where}
              draft={sel?.draft ?? ""}
              onDraft={(draft) => setSel((s) => (s ? { ...s, draft } : s))}
              onAdd={addFromSelection}
              onCancel={() => setSel(null)}
            />
          </div>
        );
      case "u": {
        const row = r.row;
        if (row.type === "line")
          return (
            <UnifiedLine
              row={row}
              tokens={rowTokens(row, colours[r.f.path], fileTokens[r.f.path]?.tokens)}
              numWidth={numWidth}
              wrap={wrap}
              selected={selectedIds.has(row.id) && sel?.path === r.f.path}
              noted={!!notedIds.get(r.f.path)?.has(row.id)}
              handlers={handlersFor(r.f.path)}
            />
          );
        return <FullRow row={row} f={r.f} sticky={stickyStyle} gutterWidth={gutterWidth} onExpand={expand} texts={data.texts} />;
      }
      case "s": {
        const row = r.row;
        if (row.type === "full") return <FullRow row={row.row} f={r.f} sticky={stickyStyle} gutterWidth={gutterWidth} onExpand={expand} texts={data.texts} />;
        const c = colours[r.f.path];
        const ft = fileTokens[r.f.path]?.tokens;
        const mine = sel?.path === r.f.path;
        const noted = notedIds.get(r.f.path);
        return (
          <SplitLine
            row={row}
            tokensFor={(x) => rowTokens(x, c, ft)}
            numWidth={numWidth}
            isSelected={(id) => mine && selectedIds.has(id)}
            isNoted={(id) => !!noted?.has(id)}
            handlers={handlersFor(r.f.path)}
          />
        );
      }
    }
  };

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scrollRef} className="absolute inset-0 overflow-auto" data-testid="diff-scroll" style={codeSizeVars(codeSize)}>
        <div className="relative" style={{ height: v.getTotalSize(), width: contentWidth }}>
          {items.map((it) => {
            const r = vrows[it.index];
            if (!r) return null;
            return (
              <div
                key={it.key}
                data-index={it.index}
                ref={v.measureElement}
                className="absolute left-0 top-0"
                style={{ transform: `translateY(${it.start}px)`, width: contentWidth }}
              >
                {renderRow(r)}
              </div>
            );
          })}
        </div>
      </div>
      {showSticky && topFile ? (
        <div className="pointer-events-none absolute left-0 top-0 z-10" style={{ width: viewportW || "100%" }}>
          <div className="pointer-events-auto shadow-sm">
            <FileHeader
              file={topFile}
              collapsed={isCollapsed(topFile.path)}
              viewed={isViewed(topFile.path)}
              noteCount={notes.filter((n) => n.path === topFile.path).length}
              revertDisabled={revertDisabled}
              canRevert={scope.source === "checkpoints"}
              actions={actions}
              className="border-t-0"
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function FullRow({
  row,
  f,
  sticky,
  gutterWidth,
  onExpand,
  texts,
}: {
  row: GapRow | MetaRow;
  f: FileDiff;
  sticky: { width: number | string };
  gutterWidth: string;
  onExpand: (f: FileDiff, gap: GapRow, dir: "up" | "down" | "all") => void;
  texts: ChangesData["texts"];
}) {
  if (row.type === "meta")
    return (
      <div className="sticky left-0" style={sticky}>
        <MetaLine row={row} />
      </div>
    );
  const t = row.key.startsWith("c") ? undefined : texts[f.path];
  return (
    <div className="sticky left-0" style={sticky}>
      <GapLine
        row={row}
        gutterWidth={gutterWidth}
        busy={t?.status === "loading"}
        unavailable={t?.status === "unavailable" ? t.reason : null}
        onExpand={(dir) => onExpand(f, row, dir)}
      />
    </div>
  );
}

function without(s: ReadonlySet<string>, p: string): ReadonlySet<string> {
  if (!s.has(p)) return s;
  const n = new Set(s);
  n.delete(p);
  return n;
}

function selectedLines(rows: Row[], sel: { anchor: string; focus: string }): LineRow[] {
  const ids = new Set(lineIdsBetween(rows, sel.anchor, sel.focus));
  return rows.filter((r): r is LineRow => r.type === "line" && ids.has(r.id));
}

function firstNewLine(rows: Row[] | undefined): number | null {
  for (const r of rows ?? []) if (r.type === "line" && r.kind !== "context" && r.newNo !== null) return r.newNo;
  return null;
}

/** For a diff whose new side is a saved point: the file is read only if it still matches it. */
function verifyFrom(scope: Diffable): string | null {
  return scope.source === "checkpoints" && scope.to.kind === "checkpoint" ? scope.to.id : null;
}
