import type { DiffLine } from "./parsePatch";

/**
 * The rows of one file's diff, ready to draw: lines from the patch, unchanged stretches folded
 * into "gap" rows that can be opened a step at a time from above or below, and lines revealed
 * from the file itself. Pure functions, tested.
 */

export type SegmentList = DiffLine["segments"];

export interface LineRow {
  type: "line";
  kind: "add" | "del" | "context";
  oldNo: number | null;
  newNo: number | null;
  text: string;
  segments?: SegmentList;
  /** The file ends on this line with no newline after it. */
  noNewline?: boolean;
  /** Stable within the file: `n<new line>` for added and unchanged lines, `o<old line>` for removed ones. */
  id: string;
  /** Where the text came from: the patch (index into its parsed lines) or the file (0-based line). */
  src: "patch" | "file";
  srcIndex: number;
}

export interface GapRow {
  type: "gap";
  key: string;
  /** Lines still hidden; `null` when not known yet (the end of a file not read yet). */
  hidden: number | null;
  /** The first hidden line, old and new numbering. */
  oldStart: number;
  newStart: number;
  /** The text after the `@@ … @@` of the hunk that follows (the enclosing function), if any. */
  header: string;
  /** More can be shown here (the text is at hand or can be read). */
  expandable: boolean;
  /** Where the gap sits: before the first hunk, between hunks or inside one, or at the end. */
  position: "start" | "middle" | "end";
}

export interface MetaRow {
  type: "meta";
  text: string;
}

export type Row = LineRow | GapRow | MetaRow;

/** How far a gap has been opened, from its top and from its bottom. */
export interface GapExpansion {
  top: number;
  bottom: number;
}

export interface BuildOptions {
  /** The file's lines on the new side, when read; lets gaps between hunks be opened. */
  fileLines: string[] | null;
  /** Gaps can be opened at all (the file on disk is the new side of this diff). */
  canExpand: boolean;
  expanded: Record<string, GapExpansion>;
  /** Runs of unchanged lines inside a hunk longer than this fold, keeping `keep` at each end. */
  foldContextOver?: number;
  keep?: number;
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

export function lineId(l: { kind: string; oldNo: number | null; newNo: number | null }): string {
  return l.kind === "del" ? `o${l.oldNo}` : `n${l.newNo}`;
}

/** Splits text into lines the way a diff counts them (a final newline does not add a line). */
export function splitLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

interface GapSpec {
  key: string;
  oldStart: number;
  newStart: number;
  count: number | null;
  header: string;
  position: GapRow["position"];
  /** The hidden text when it is already known (folded context inside a hunk). */
  known: string[] | null;
  /** Index in the parsed patch of the first known line. */
  knownSrc: number;
}

function emitGap(out: Row[], g: GapSpec, opts: BuildOptions) {
  const source = g.known ?? opts.fileLines;
  const canReveal = !!g.known || (opts.canExpand && !!opts.fileLines);
  let count = g.count;
  if (count === null && opts.fileLines) count = Math.max(0, opts.fileLines.length - (g.newStart - 1));
  if (count !== null && count <= 0) return;
  const e = opts.expanded[g.key] ?? { top: 0, bottom: 0 };
  let top = 0;
  let bottom = 0;
  if (canReveal && count !== null) {
    top = Math.min(Math.max(0, e.top), count);
    bottom = Math.min(Math.max(0, e.bottom), count - top);
  }
  const line = (i: number): LineRow => {
    const newNo = g.newStart + i;
    const text = g.known ? (g.known[i] ?? "") : (source?.[newNo - 1] ?? "");
    return {
      type: "line",
      kind: "context",
      oldNo: g.oldStart + i,
      newNo,
      text,
      id: `n${newNo}`,
      src: g.known ? "patch" : "file",
      srcIndex: g.known ? g.knownSrc + i : newNo - 1,
    };
  };
  for (let i = 0; i < top; i++) out.push(line(i));
  const hidden = count === null ? null : count - top - bottom;
  if (hidden === null || hidden > 0)
    out.push({
      type: "gap",
      key: g.key,
      hidden,
      oldStart: g.oldStart + top,
      newStart: g.newStart + top,
      header: g.header,
      expandable: g.known ? true : opts.canExpand,
      position: g.position,
    });
  if (count !== null) for (let i = count - bottom; i < count; i++) out.push(line(i));
}

/**
 * Builds the rows of a unified diff from parsed patch lines (`parsePatch`), folding what did not
 * change and opening the folds the person asked to see.
 */
export function buildRows(lines: DiffLine[], opts: BuildOptions): Row[] {
  const out: Row[] = [];
  const foldOver = opts.foldContextOver ?? 12;
  const keep = opts.keep ?? 3;
  let nextOld = 1;
  let nextNew = 1;
  let hunkIndex = -1;
  let sawHunk = false;
  let i = 0;
  while (i < lines.length) {
    const l = lines[i]!;
    if (l.kind === "hunk") {
      hunkIndex++;
      sawHunk = true;
      const m = HUNK_RE.exec(l.text);
      const oldStart = m ? Number(m[1]) : nextOld;
      const newStart = m ? Number(m[3]) : nextNew;
      const header = m?.[5]?.trim() ?? "";
      // A side with no lines ("-0,0" for a new file) starts after line 0.
      const gapOld = Math.max(1, oldStart);
      const gapNew = Math.max(1, newStart);
      const count = Math.min(gapNew - nextNew, gapOld - nextOld);
      if (count > 0)
        emitGap(
          out,
          {
            key: `h${hunkIndex}`,
            oldStart: nextOld,
            newStart: nextNew,
            count,
            header,
            position: hunkIndex === 0 ? "start" : "middle",
            known: null,
            knownSrc: 0,
          },
          opts,
        );
      nextOld = oldStart === 0 ? 1 : oldStart;
      nextNew = newStart === 0 ? 1 : newStart;
      i++;
      continue;
    }
    if (l.kind === "meta") {
      out.push({ type: "meta", text: l.text });
      i++;
      continue;
    }
    if (l.kind === "context") {
      // A run of unchanged lines inside a hunk: fold its middle if it is long.
      let j = i;
      while (j < lines.length && lines[j]!.kind === "context") j++;
      const run = lines.slice(i, j);
      const atEnd = j >= lines.length || lines[j]!.kind === "hunk";
      const atStart = i === 0 || lines[i - 1]!.kind === "hunk";
      const keepTop = atStart ? 0 : keep;
      const keepBottom = atEnd ? 0 : keep;
      if (run.length > foldOver && run.length - keepTop - keepBottom > 0) {
        for (let k = 0; k < keepTop; k++) out.push(toRow(run[k]!, i + k));
        const foldStart = keepTop;
        const foldEnd = run.length - keepBottom;
        const first = run[foldStart]!;
        emitGap(
          out,
          {
            key: `c${i + foldStart}`,
            oldStart: first.oldNo ?? 0,
            newStart: first.newNo ?? 0,
            count: foldEnd - foldStart,
            header: "",
            position: "middle",
            known: run.slice(foldStart, foldEnd).map((x) => x.text),
            knownSrc: i + foldStart,
          },
          opts,
        );
        for (let k = foldEnd; k < run.length; k++) out.push(toRow(run[k]!, i + k));
      } else {
        for (let k = 0; k < run.length; k++) out.push(toRow(run[k]!, i + k));
      }
      const last = run[run.length - 1]!;
      nextOld = (last.oldNo ?? nextOld) + 1;
      nextNew = (last.newNo ?? nextNew) + 1;
      i = j;
      continue;
    }
    out.push(toRow(l, i));
    if (l.kind === "add") nextNew = (l.newNo ?? nextNew) + 1;
    else if (l.kind === "del") nextOld = (l.oldNo ?? nextOld) + 1;
    i++;
  }
  if (sawHunk && opts.canExpand && (opts.fileLines === null || opts.fileLines.length >= nextNew))
    emitGap(out, { key: "end", oldStart: nextOld, newStart: nextNew, count: null, header: "", position: "end", known: null, knownSrc: 0 }, opts);
  return out;
}

function toRow(l: DiffLine, index: number): LineRow {
  return {
    type: "line",
    kind: l.kind as LineRow["kind"],
    oldNo: l.oldNo,
    newNo: l.newNo,
    text: l.text,
    segments: l.segments,
    ...(l.noNewline ? { noNewline: true } : {}),
    id: lineId(l),
    src: "patch",
    srcIndex: index,
  };
}

/** Opens a gap further: `direction` "down" shows lines under the hunk above, "up" lines over the hunk below. */
export function expandGap(
  expanded: Record<string, GapExpansion>,
  key: string,
  direction: "up" | "down" | "all",
  step = 20,
): Record<string, GapExpansion> {
  const e = expanded[key] ?? { top: 0, bottom: 0 };
  const next =
    direction === "all"
      ? { top: Number.MAX_SAFE_INTEGER, bottom: 0 }
      : direction === "down"
        ? { ...e, top: e.top + step }
        : { ...e, bottom: e.bottom + step };
  return { ...expanded, [key]: next };
}

/** A row of the side-by-side view: the old line at the left, the new one at the right. */
export type SplitRow =
  | { type: "pair"; left: LineRow | null; right: LineRow | null }
  | { type: "full"; row: GapRow | MetaRow };

/**
 * Pairs unified rows into side-by-side rows: unchanged lines on both sides, a run of removed
 * lines beside the run of added lines that follows it (row by row, the longer run padded).
 */
export function pairRows(rows: Row[]): SplitRow[] {
  const out: SplitRow[] = [];
  let i = 0;
  while (i < rows.length) {
    const r = rows[i]!;
    if (r.type !== "line") {
      out.push({ type: "full", row: r });
      i++;
      continue;
    }
    if (r.kind === "context") {
      out.push({ type: "pair", left: r, right: r });
      i++;
      continue;
    }
    const dels: LineRow[] = [];
    while (i < rows.length) {
      const x = rows[i]!;
      if (x.type !== "line" || x.kind !== "del") break;
      dels.push(x);
      i++;
    }
    const adds: LineRow[] = [];
    while (i < rows.length) {
      const x = rows[i]!;
      if (x.type !== "line" || x.kind !== "add") break;
      adds.push(x);
      i++;
    }
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) out.push({ type: "pair", left: dels[k] ?? null, right: adds[k] ?? null });
  }
  return out;
}

/** The ids of the line rows from `a` to `b` (either order), in row order. */
export function lineIdsBetween(rows: Row[], a: string, b: string): string[] {
  const lines = rows.filter((r): r is LineRow => r.type === "line");
  const ia = lines.findIndex((r) => r.id === a);
  const ib = lines.findIndex((r) => r.id === b);
  if (ia < 0 || ib < 0) return [];
  const [s, e] = ia <= ib ? [ia, ib] : [ib, ia];
  return lines.slice(s, e + 1).map((r) => r.id);
}
