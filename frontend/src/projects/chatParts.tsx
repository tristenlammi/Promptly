import { Check, ChevronDown, ChevronRight, Copy, FolderOpen, Loader2, MonitorPlay, Users, X } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import type { Agent, Job } from "@/api/projects";
import { cn } from "@/utils/cn";

import { agentBusy } from "./crewWords";
import { clockWords, stepsLine, type Row } from "./workWords";

/**
 * The small pieces that keep the conversation a conversation: the AI's words
 * (as markdown), the step-by-step log folded into one line, one slim line
 * for what the crew is doing, and where the project's folder is.
 */

const muted = "text-[var(--text-muted)]";

// ------------------------------------------------------------------ the AI's words

const PLUGINS = [remarkGfm];
const PARTS: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow">
      {children}
    </a>
  ),
  // A picture named by the model is not fetched: its address is shown as a link instead.
  img: ({ src, alt }) => (
    <a href={typeof src === "string" ? src : undefined} target="_blank" rel="noopener noreferrer nofollow">
      {alt || "image"}
    </a>
  ),
};

/**
 * What the AI wrote, as markdown: bold, lists, code, tables, links. The same
 * renderer the rest of the app uses (react-markdown with GitHub's extras).
 * No HTML from the model is ever drawn: without a raw-HTML plugin a tag in
 * the text shows as text. Links open in a new tab and say nothing about
 * where they came from.
 */
export const Words = memo(function Words({ text, className }: { text: string; className?: string }) {
  return (
    <div data-testid="words" className={cn("promptly-prose min-w-0 break-words text-[15px] text-[var(--text)]", className)}>
      <ReactMarkdown remarkPlugins={PLUGINS} components={PARTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
});

// ------------------------------------------------------------------ the step-by-step log, folded

/** How many crew jobs are where, in one line: "5 of 6 jobs landed · 1 working". */
export function crewLineWords(jobs: Job[], agents: Agent[]): string {
  if (jobs.length === 0) return "";
  const finished = jobs.filter((j) => j.state === "landed" || j.state === "done").length;
  const failed = jobs.filter((j) => j.state === "failed").length;
  const stopped = jobs.filter((j) => j.state === "stopped").length;
  const back = jobs.filter((j) => j.state === "sent_back").length;
  const working = agents.filter((a) => jobs.some((j) => j.id === a.job_id) && agentBusy(a)).length;
  const waiting = jobs.filter((j) => j.state === "waiting").length;
  const builders = jobs.some((j) => j.role === "builder");
  const bits = [
    `${finished} of ${jobs.length} job${jobs.length === 1 ? "" : "s"} ${builders ? "landed" : "finished"}`,
    working ? `${working} working` : null,
    back ? `${back} sent back` : null,
    waiting && !working ? `${waiting} waiting to start` : null,
    failed ? `${failed} didn't finish` : null,
    stopped ? `${stopped} stopped` : null,
  ].filter(Boolean);
  return bits.join(" · ");
}

/** One slim line under the current reply: what the crew is doing. It opens the crew panel, where every job is. */
export function CrewStatusLine({ jobs, agents, live, onOpen }: { jobs: Job[]; agents: Agent[]; live: boolean; onOpen?: () => void }) {
  if (jobs.length === 0) return null;
  const working = live && agents.some((a) => jobs.some((j) => j.id === a.job_id) && agentBusy(a));
  return (
    <button
      type="button"
      data-testid="crew-status"
      onClick={onOpen}
      className={cn("flex w-full items-center gap-2 rounded-lg px-1 py-1 text-left text-xs hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]", muted)}
    >
      {working ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" aria-hidden /> : <Users className="h-3.5 w-3.5 shrink-0" aria-hidden />}
      <span className="min-w-0 flex-1 truncate">{crewLineWords(jobs, agents)}</span>
      <span className="shrink-0 font-medium text-[var(--accent-text,var(--accent))]">See the crew</span>
      <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
    </button>
  );
}

/** One slim line where the AI started a preview: what it shows, and the way to open the Preview pane. */
export function PreviewLine({ text, onOpen }: { text: string; onOpen?: () => void }) {
  return (
    <button
      type="button"
      data-testid="preview-line"
      onClick={onOpen}
      disabled={!onOpen}
      className={cn("flex w-full items-center gap-2 rounded-lg px-1 py-1 text-left text-xs hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:hover:bg-transparent", muted)}
    >
      <MonitorPlay className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{text}</span>
      {onOpen && (
        <>
          <span className="shrink-0 font-medium text-[var(--accent-text,var(--accent))]">Open preview</span>
          <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
        </>
      )}
    </button>
  );
}

/**
 * A stretch of steps (reads, changes, commands, checks, notes) as one line
 * that opens: "7 steps · 4 looks, 2 changes, 1 command". While the last of
 * them is still going, the line says what it is doing.
 */
export function StepsGroup({ rows, live, startOpen = false, children }: { rows: Row[]; live: boolean; startOpen?: boolean; children: (row: Row) => React.ReactNode }) {
  const [open, setOpen] = useState(startOpen);
  const going = live ? (rows.find((r) => r.state === "running") ?? null) : null;
  const running = going !== null;
  const failed = rows.some((r) => r.kind !== "note" && r.state === "failed");
  // Closed, it still says what is being done right now; a command that is running shows its output as it comes.
  const now = going && going.kind !== "command" ? going : null;
  return (
    <div data-testid="steps-group" data-open={open} className="flex flex-col gap-2">
      <button
        type="button"
        data-testid="steps-toggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn("flex w-full items-center gap-2 rounded-lg px-1 py-1 text-left text-xs hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]", muted)}
      >
        {running ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" aria-hidden />
        ) : failed ? (
          <X className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" aria-hidden />
        ) : (
          <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />
        )}
        <span className="shrink-0 font-medium">{stepsLine(rows)}</span>
        {now && !open && <span className={cn("min-w-0 flex-1 truncate", now.code && "font-mono")}>{now.text}</span>}
        <span className="ml-auto shrink-0">{open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}</span>
      </button>
      {open ? <div className="flex flex-col gap-2 border-l-2 border-[var(--border)] pl-3">{rows.map((r) => children(r))}</div> : going && going.kind === "command" ? children(going) : null}
    </div>
  );
}

/** Seconds since ``since``, counting while ``live`` (only this line is drawn again each second). */
function useClock(since: string | null | undefined, live: boolean): string | null {
  const start = since ? Date.parse(since) : NaN;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  return live && Number.isFinite(start) ? clockWords(now - start) : null;
}

/**
 * A prompt's work as ONE quiet line that opens to every step and what the
 * AI said along the way. While it works the line is live: what is being done
 * right now, the crew's state and the time so far, with Stop beside it.
 */
export function ActivityLine({
  rows,
  live,
  online = true,
  since,
  summary,
  crew,
  stop,
  startOpen = false,
  whileClosed,
  children,
}: {
  /** Shown under the line while it is closed: a command that is running, with its output as it comes. */
  whileClosed?: React.ReactNode;
  rows: Row[];
  live: boolean;
  online?: boolean;
  since?: string | null;
  /** Once it has ended: "Worked for 9 min · 5 jobs · 14 steps". */
  summary: string | null;
  /** With a crew, while it works: what the crew is doing (a slim line of its own). */
  crew?: React.ReactNode;
  stop?: React.ReactNode;
  startOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  const clock = useClock(since, live);
  const going = live ? ([...rows].reverse().find((r) => r.state === "running" && r.kind !== "words") ?? null) : null;
  const failed = rows.some((r) => (r.kind === "tool" || r.kind === "command") && r.state === "failed");
  const hidden = rows.reduce((k, r) => k + (r.masked ?? 0), 0);
  const secrets = hidden ? ` · ${hidden} value${hidden === 1 ? "" : "s"} that looked like a secret hidden` : "";
  const words = live ? (!online ? "Waiting for your computer…" : going ? going.text : "Working…") : (summary ?? stepsLine(rows));
  return (
    <div data-testid="activity" data-open={open} data-live={live ? "yes" : "no"} className="flex flex-col gap-2">
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          data-testid="activity-toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cn("flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1 py-1 text-left text-xs hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D97757]", muted)}
        >
          {live ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#D97757]" aria-hidden />
          ) : failed ? (
            <X className="h-3.5 w-3.5 shrink-0" aria-hidden />
          ) : (
            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />
          )}
          <span role={live ? "status" : undefined} className={cn("min-w-0 truncate", going?.code && "font-mono")}>
            {words}
            {secrets}
          </span>
          {clock && <span className="shrink-0 tabular-nums">· {clock}</span>}
          <span className="ml-auto shrink-0">{open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}</span>
        </button>
        {stop}
      </div>
      {crew}
      {open ? <div className="flex flex-col gap-2 border-l-2 border-[var(--border)] pl-3">{children}</div> : whileClosed}
    </div>
  );
}

// ------------------------------------------------------------------ where the folder is

/** A long path with its middle left out: the start (the drive) and the end (the folder) are what tell it apart. */
export function middle(text: string, max = 52): string {
  if (text.length <= max) return text;
  const keep = max - 1;
  const head = Math.ceil(keep * 0.4);
  return `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`;
}

/**
 * Where the project lives: the folder's full path on its computer when the
 * computer said it (older apps don't: then the folder's name), and the
 * computer's name. The path is text and only text: it is never a link.
 * Long ones are shortened in the middle; a tap shows the whole of it, and it
 * can be copied.
 */
export function FolderWhere({ path, name, computer, away, className, quiet = false }: { path?: string | null; name: string; computer: string | null; away?: boolean; className?: string; quiet?: boolean }) {
  const [whole, setWhole] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = path || name;
  // "Copied" goes back after a moment; the timer goes with the line if it is taken away first.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      // No clipboard here: the whole path is on screen to select instead.
      setWhole(true);
    }
  };
  return (
    <span data-testid="folder-where" title={quiet ? `On ${computer ?? "no computer"}${away ? " (away)" : ""}` : undefined} className={cn("flex min-w-0 items-center gap-1.5 text-xs", muted, className)}>
      <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <button
        type="button"
        data-testid="folder-path"
        title={text}
        aria-label={`Folder: ${text}. ${whole ? "Show it shortened" : "Show the whole path"}`}
        aria-expanded={whole}
        onClick={() => setWhole(!whole)}
        className={cn("min-w-0 text-left font-mono text-[12px] text-[var(--text)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]", whole ? "break-all" : "truncate")}
      >
        {whole ? text : middle(text)}
      </button>
      {quiet ? (
        away ? <span className="shrink-0">(computer away)</span> : null
      ) : (
        <span className="shrink-0">
          on {computer ?? "no computer"}
          {away ? " (away)" : ""}
        </span>
      )}
      {path && (
        <button
          type="button"
          data-testid="folder-copy"
          onClick={() => void copy()}
          aria-label={copied ? "Copied" : "Copy the folder's path"}
          title={copied ? "Copied" : "Copy the folder's path"}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full hover:bg-[var(--hover)] hover:text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-[var(--success)]" /> : <Copy className="h-3.5 w-3.5" />}
        </button>
      )}
    </span>
  );
}
