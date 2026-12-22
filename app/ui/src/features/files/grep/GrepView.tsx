import { CaseSensitive, Regex, Search, X } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { EmptyState, IconButton, Input, Spinner } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { GrepMatch, WorkspaceRef } from "@/protocol";
import { entryIcon } from "../icons";
import { baseName, parentOf } from "../paths";
import { VirtualRows } from "../VirtualRows";
import { GREP_LIMIT, markRanges, useGrep, type GrepOptions } from "./useGrep";

type Row = { kind: "file"; path: string; count: number } | { kind: "match"; match: GrepMatch };

interface Props {
  workspace: WorkspaceRef;
  options: GrepOptions;
  onOptions: (o: GrepOptions) => void;
  /** Opens a file at a line. */
  onOpen: (path: string, line: number) => void;
}

/** Search in files: `files.grep`, grouped by file, the match marked in each line. */
export function GrepView({ workspace, options, onOptions, onOpen }: Props) {
  const state = useGrep(workspace, options);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState(-1);

  useEffect(() => {
    input.current?.focus();
  }, []);

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const byPath = new Map<string, GrepMatch[]>();
    for (const m of state.matches) {
      const l = byPath.get(m.path);
      if (l) l.push(m);
      else byPath.set(m.path, [m]);
    }
    for (const [path, ms] of byPath) {
      out.push({ kind: "file", path, count: ms.length });
      for (const match of ms) out.push({ kind: "match", match });
    }
    return out;
  }, [state.matches]);

  const files = useMemo(() => new Set(state.matches.map((m) => m.path)).size, [state.matches]);

  const step = (from: number, dir: 1 | -1) => {
    for (let i = from + dir; i >= 0 && i < rows.length; i += dir) if (rows[i]?.kind === "match") return i;
    return from;
  };
  const activate = (i: number) => {
    const r = rows[i];
    if (r?.kind === "match") onOpen(r.match.path, r.match.line);
    else if (r?.kind === "file") onOpen(r.path, 1);
  };
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "ArrowDown") setCursor(step(cursor, 1));
    else if (e.key === "ArrowUp") {
      const up = step(cursor, -1);
      if (up === cursor || cursor <= 1) input.current?.focus();
      else setCursor(up);
    } else if (e.key === "Home") setCursor(step(-1, 1));
    else if (e.key === "End") setCursor(step(rows.length, -1));
    else if (e.key === "Enter") activate(cursor);
    else return;
    e.preventDefault();
  };
  const onInputKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && rows.length > 0) {
      setCursor(step(-1, 1));
      list.current?.focus();
      e.preventDefault();
    } else if (e.key === "Escape" && options.query) {
      onOptions({ ...options, query: "" });
      e.preventDefault();
      e.stopPropagation();
    }
  };

  let summary: string | null = null;
  if (state.status === "ready") {
    summary = state.truncated
      ? `Showing the first ${GREP_LIMIT} matches. Narrow the search to see the rest.`
      : state.matches.length === 0
        ? null
        : `${state.matches.length} ${state.matches.length === 1 ? "match" : "matches"} in ${files} ${files === 1 ? "file" : "files"}`;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-2 py-1.5">
        <Input
          ref={input}
          size="sm"
          className="min-w-0 flex-1"
          aria-label="Search in files"
          placeholder={options.regex ? "Regular expression" : "Search in files"}
          value={options.query}
          onChange={(e) => {
            onOptions({ ...options, query: e.target.value });
            setCursor(-1);
          }}
          onKeyDown={onInputKey}
          leading={state.status === "loading" ? <Spinner size="xs" /> : <Search />}
          trailing={
            options.query ? (
              <IconButton
                size="xs"
                label="Clear search"
                icon={<X />}
                onClick={() => {
                  onOptions({ ...options, query: "" });
                  input.current?.focus();
                }}
              />
            ) : undefined
          }
          autoComplete="off"
          spellCheck={false}
        />
        <IconButton
          size="sm"
          label="Match case"
          icon={<CaseSensitive />}
          active={options.caseSensitive}
          onClick={() => {
            onOptions({ ...options, caseSensitive: !options.caseSensitive });
            input.current?.focus();
          }}
        />
        <IconButton
          size="sm"
          label="Regular expression"
          icon={<Regex />}
          active={options.regex}
          onClick={() => {
            onOptions({ ...options, regex: !options.regex });
            input.current?.focus();
          }}
        />
      </div>
      {summary ? (
        <div className={cn("shrink-0 px-3 pb-1 text-xs", state.truncated ? "text-warning-text" : "text-fg-subtle")}>{summary}</div>
      ) : null}
      <div className="min-h-0 flex-1">
        {state.status === "error" ? (
          <p role="alert" className="px-3 py-2 text-sm text-danger-text">
            {state.error}
          </p>
        ) : state.status === "idle" ? (
          <EmptyState compact icon={<Search />} title="Search the whole project" description="Type to look inside every file. Folders such as node_modules are skipped." />
        ) : state.status === "ready" && rows.length === 0 ? (
          <EmptyState compact icon={<Search />} title="No matches" description={options.regex ? "Nothing matches that expression." : "Nothing contains that text."} />
        ) : (
          <VirtualRows
            rows={rows}
            rowHeight={24}
            cursor={cursor}
            idPrefix="gr"
            role="listbox"
            label="Search results"
            className="h-full"
            scrollRef={list}
            onKeyDown={onListKey}
            rowKey={(r, i) => (r.kind === "file" ? `f:${r.path}` : `m:${r.match.path}:${r.match.line}:${i}`)}
            renderRow={(r, i) =>
              r.kind === "file" ? (
                <div
                  id={`gr-${i}`}
                  role="presentation"
                  onClick={() => onOpen(r.path, 1)}
                  className="flex h-full cursor-default items-center gap-1.5 bg-subtle px-2 text-sm [&_svg]:size-3.5 [&_svg]:shrink-0"
                  title={r.path}
                >
                  <span className="text-fg-subtle">{entryIcon(baseName(r.path), false)}</span>
                  <span className="shrink-0 font-medium text-fg">{baseName(r.path)}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-fg-subtle">{parentOf(r.path)}</span>
                  <span className="text-xs text-fg-subtle">{r.count}</span>
                </div>
              ) : (
                <div
                  id={`gr-${i}`}
                  role="option"
                  aria-selected={cursor === i}
                  onClick={() => {
                    setCursor(i);
                    onOpen(r.match.path, r.match.line);
                  }}
                  title={`${r.match.path}:${r.match.line}`}
                  className={cn(
                    "flex h-full cursor-default items-center gap-2 pl-3 pr-2 font-mono text-xs hover:bg-hover",
                    cursor === i && "bg-hover shadow-[inset_2px_0_0_var(--accent)]",
                  )}
                >
                  <span className="w-8 shrink-0 text-right text-fg-subtle">{r.match.line}</span>
                  <Preview text={r.match.text} options={options} />
                </div>
              )
            }
          />
        )}
      </div>
    </div>
  );
}

/** One matching line: leading space dropped, long lines cut around the first match, every match marked. */
function Preview({ text, options }: { text: string; options: GrepOptions }) {
  const parts = useMemo(() => {
    const lead = text.length - text.trimStart().length;
    let shown = text.slice(lead).slice(0, 400);
    let ranges = markRanges(text, options)
      .map(([a, b]): [number, number] => [a - lead, b - lead])
      .filter(([a]) => a >= 0 && a < shown.length);
    let prefix = "";
    const first = ranges[0];
    if (first && first[0] > 50) {
      const cut = first[0] - 30;
      shown = shown.slice(cut);
      ranges = ranges.map(([a, b]): [number, number] => [a - cut, b - cut]).filter(([a]) => a >= 0);
      prefix = "…";
    }
    const out: { text: string; hit: boolean }[] = [];
    let at = 0;
    for (const [a, b] of ranges) {
      if (a < at) continue;
      if (a > at) out.push({ text: shown.slice(at, a), hit: false });
      out.push({ text: shown.slice(a, Math.min(b, shown.length)), hit: true });
      at = Math.min(b, shown.length);
    }
    if (at < shown.length) out.push({ text: shown.slice(at), hit: false });
    return { prefix, out };
  }, [text, options]);
  return (
    <span className="min-w-0 flex-1 truncate whitespace-pre text-fg-muted">
      {parts.prefix}
      {parts.out.map((p, i) => (
        <Fragment key={i}>
          {p.hit ? <mark className="rounded-xs bg-warning-soft px-px text-fg">{p.text}</mark> : p.text}
        </Fragment>
      ))}
    </span>
  );
}
