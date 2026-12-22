import { ChevronDown, ChevronsUpDown, ChevronUp, MessageSquarePlus } from "lucide-react";
import { memo, type MouseEvent, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { linePieces, type Tok } from "./pieces";
import type { GapRow, LineRow, MetaRow, SplitRow } from "./rows";

/*
 * The rows of a diff, drawn: the one diff look of the app (the Changes panel, the timeline, the
 * Git panel, approvals). Each is one line tall unless wrapping; a virtual list around them
 * measures what it draws. Text size and line height come from the CSS variables
 * `--pp-code-size` / `--pp-code-line` (see `codeSizeVars`), 12 px / 20 px when unset.
 */

/** The line height when no code size is set (an estimate for virtual lists). */
export const LINE_H = 20;

/** Font size and line height of a diff row. */
export const ROW_TEXT = "font-mono text-[length:var(--pp-code-size,12px)] leading-[var(--pp-code-line,20px)]";

const rowTone = { add: "bg-diff-add-bg", del: "bg-diff-del-bg", context: "" } as const;
const gutterTone = {
  add: "bg-diff-add-gutter text-diff-add-fg",
  del: "bg-diff-del-gutter text-diff-del-fg",
  context: "text-fg-subtle",
} as const;

/** The text of one line: syntax colours, words that changed marked. */
export const Code = memo(function Code({ row, tokens }: { row: LineRow; tokens: Tok[] | undefined }) {
  const eol = row.noNewline ? (
    <span className="ml-1 select-none font-sans text-2xs text-fg-subtle" title="No newline at the end of the file">
      no newline at end
    </span>
  ) : null;
  if (!row.text)
    return (
      <>
        <span>{"​"}</span>
        {eol}
      </>
    );
  const pieces = linePieces(row.text, tokens, row.kind === "context" ? undefined : row.segments);
  return (
    <>
      {pieces.map((p, i) => (
        <span
          key={i}
          style={p.style}
          className={cn(
            p.style && "[color:var(--shiki-light)] dark:[color:var(--shiki-dark)]",
            p.changed && (row.kind === "add" ? "rounded-xs bg-diff-add-word" : "rounded-xs bg-diff-del-word"),
          )}
        >
          {p.text}
        </span>
      ))}
      {eol}
    </>
  );
});

export interface GutterHandlers {
  /** Mouse down on a line number: start (or with Shift, extend) a selection for a note. */
  onGutterDown: (id: string, e: MouseEvent) => void;
  /** The mouse moved over a line number while a selection is being dragged. */
  onGutterEnter: (id: string) => void;
}

function Num({
  n,
  id: rowId,
  tone,
  width,
  handlers,
  selected,
  noted,
  label,
}: {
  n: number | null;
  id: string | null;
  tone: string;
  width: string;
  handlers: GutterHandlers | undefined;
  selected: boolean;
  noted: boolean;
  label: string;
}) {
  // Without handlers a line number is just a number.
  const id = handlers ? rowId : null;
  return (
    <span
      role={id ? "button" : undefined}
      aria-label={id ? label : undefined}
      onMouseDown={id && handlers ? (e) => handlers.onGutterDown(id, e) : undefined}
      onMouseEnter={id && handlers ? () => handlers.onGutterEnter(id) : undefined}
      style={{ width }}
      className={cn(
        "group/num relative shrink-0 select-none px-1.5 text-right tabular-nums",
        tone,
        id && "cursor-pointer hover:text-fg",
        selected && "!bg-accent-soft !text-accent-text",
      )}
    >
      {noted ? <span className="absolute inset-y-0 left-0 w-0.5 bg-accent" aria-hidden /> : null}
      {id && n !== null ? (
        <MessageSquarePlus className="absolute left-0.5 top-[3px] hidden size-3.5 text-accent-text group-hover/num:block" aria-hidden />
      ) : null}
      {n ?? ""}
    </span>
  );
}

/** One line of the unified view: old number, new number, mark, text. */
export const UnifiedLine = memo(function UnifiedLine({
  row,
  tokens,
  numWidth,
  wrap,
  selected = false,
  noted = false,
  handlers,
}: {
  row: LineRow;
  tokens: Tok[] | undefined;
  numWidth: string;
  wrap: boolean;
  selected?: boolean;
  noted?: boolean;
  /** With these, a line number starts a note (the Changes panel). */
  handlers?: GutterHandlers;
}) {
  const label = `Add a note on ${row.kind === "del" ? `removed line ${row.oldNo}` : `line ${row.newNo}`}`;
  return (
    <div className={cn("flex", ROW_TEXT, rowTone[row.kind], selected && "bg-accent-soft shadow-[inset_3px_0_0_var(--color-accent)]")}>
      <Num n={row.oldNo} id={row.id} tone={gutterTone[row.kind]} width={numWidth} handlers={handlers} selected={selected} noted={noted} label={label} />
      <Num n={row.newNo} id={row.id} tone={gutterTone[row.kind]} width={numWidth} handlers={handlers} selected={selected} noted={false} label={label} />
      <span aria-hidden className={cn("w-4 shrink-0 select-none text-center", row.kind === "add" && "text-diff-add-fg", row.kind === "del" && "text-diff-del-fg")}>
        {row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}
      </span>
      <span className={cn("min-w-0 flex-1 pr-4 [tab-size:4]", wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre")}>
        <Code row={row} tokens={tokens} />
      </span>
    </div>
  );
});

function Half({
  row,
  side,
  tokens,
  numWidth,
  selected,
  noted,
  handlers,
}: {
  row: LineRow | null;
  side: "left" | "right";
  tokens: Tok[] | undefined;
  numWidth: string;
  selected: boolean;
  noted: boolean;
  handlers: GutterHandlers | undefined;
}) {
  if (!row) return <div className={cn("flex min-w-0 flex-1 bg-subtle/60", side === "left" && "border-r border-border-subtle")} />;
  const kind = row.kind;
  const n = side === "left" ? row.oldNo : row.newNo;
  const label = `Add a note on ${side === "left" && kind !== "context" ? `removed line ${row.oldNo}` : `line ${row.newNo}`}`;
  return (
    <div className={cn("flex min-w-0 flex-1", rowTone[kind], selected && "bg-accent-soft shadow-[inset_3px_0_0_var(--color-accent)]", side === "left" && "border-r border-border-subtle")}>
      <Num n={n} id={row.id} tone={gutterTone[kind]} width={numWidth} handlers={handlers} selected={selected} noted={noted} label={label} />
      <span aria-hidden className={cn("w-4 shrink-0 select-none text-center", kind === "add" && "text-diff-add-fg", kind === "del" && "text-diff-del-fg")}>
        {kind === "add" ? "+" : kind === "del" ? "-" : " "}
      </span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-all pr-2 [tab-size:4]">
        <Code row={row} tokens={tokens} />
      </span>
    </div>
  );
}

/** One row of the side-by-side view. Always wraps (each side is half as wide). */
export const SplitLine = memo(function SplitLine({
  row,
  tokensFor,
  numWidth,
  isSelected = never,
  isNoted = never,
  handlers,
}: {
  row: Extract<SplitRow, { type: "pair" }>;
  tokensFor: (r: LineRow) => Tok[] | undefined;
  numWidth: string;
  isSelected?: (id: string) => boolean;
  isNoted?: (id: string) => boolean;
  handlers?: GutterHandlers;
}) {
  return (
    <div className={cn("flex", ROW_TEXT)}>
      <Half
        row={row.left}
        side="left"
        tokens={row.left ? tokensFor(row.left) : undefined}
        numWidth={numWidth}
        selected={!!row.left && isSelected(row.left.id)}
        noted={!!row.left && isNoted(row.left.id)}
        handlers={handlers}
      />
      <Half
        row={row.right}
        side="right"
        tokens={row.right ? tokensFor(row.right) : undefined}
        numWidth={numWidth}
        selected={!!row.right && isSelected(row.right.id)}
        noted={!!row.right && isNoted(row.right.id)}
        handlers={handlers}
      />
    </div>
  );
});

/** A fold of unchanged lines, with buttons to open it from above, from below, or all at once. */
export function GapLine({
  row,
  gutterWidth,
  onExpand,
  busy,
  unavailable,
}: {
  row: GapRow;
  gutterWidth: string;
  onExpand: (direction: "up" | "down" | "all") => void;
  busy: boolean;
  unavailable: string | null;
}) {
  const can = row.expandable && !unavailable;
  const small = row.hidden !== null && row.hidden <= 20;
  const btn = (dir: "up" | "down" | "all", icon: ReactNode, label: string) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={busy}
      onClick={() => onExpand(dir)}
      className="flex h-5 w-6 items-center justify-center rounded-xs text-diff-hunk-fg hover:bg-hover hover:text-fg focus-ring disabled:opacity-50 [&_svg]:size-3.5"
    >
      {icon}
    </button>
  );
  const count =
    row.hidden === null
      ? "More of the file"
      : `${row.hidden} unchanged line${row.hidden === 1 ? "" : "s"}`;
  return (
    <div className={cn("flex min-h-6 items-center bg-diff-hunk-bg text-diff-hunk-fg", ROW_TEXT)}>
      <div style={{ width: gutterWidth }} className="flex shrink-0 items-center justify-center gap-0.5">
        {can ? (
          small || row.hidden === null ? (
            btn(row.position === "end" ? "down" : row.position === "start" ? "up" : "all", <ChevronsUpDown />, row.hidden === null ? "Show more lines" : `Show ${row.hidden} more lines`)
          ) : (
            <>
              {row.position !== "start" ? btn("down", <ChevronDown />, "Show 20 more lines below the change above") : null}
              {row.position !== "end" ? btn("up", <ChevronUp />, "Show 20 more lines above the change below") : null}
            </>
          )
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-2 truncate px-2">
        <span className="shrink-0">{count}</span>
        {row.header ? <span className="truncate text-fg-subtle">{row.header}</span> : null}
        {can && !small && row.hidden !== null ? (
          <button type="button" onClick={() => onExpand("all")} disabled={busy} className="shrink-0 rounded-xs px-1 font-sans text-xs hover:bg-hover hover:text-fg focus-ring">
            Show all
          </button>
        ) : null}
        {unavailable ? <span className="truncate font-sans text-xs text-fg-subtle">{unavailable}</span> : null}
      </div>
    </div>
  );
}

export function MetaLine({ row }: { row: MetaRow }) {
  return <div className={cn("px-3 italic text-fg-subtle", ROW_TEXT)}>{row.text}</div>;
}

function never(): boolean {
  return false;
}
