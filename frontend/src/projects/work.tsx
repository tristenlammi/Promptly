import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  CircleSlash,
  EyeOff,
  File as FileIcon,
  FileDiff,
  Folder as FolderIcon,
  FolderOpen,
  History as HistoryIcon,
  Loader2,
  Pencil,
  Search,
  Square,
  Terminal,
  Undo2,
  WifiOff,
  X,
} from "lucide-react";
import { memo, useMemo, useState, type ReactNode } from "react";

import type { Ask, AskAnswer, Attached, ChangedFile, CheckSuggestion, Gate, History, Memory, Step, TreeEntry, Turn, TurnSummary } from "@/api/projects";
import { Button } from "@/components/shared/Button";
import { cn } from "@/utils/cn";

import { SentAttachments } from "./attach";
import { PreviewLine, StepsGroup, Words } from "./chatParts";
import { OwnMessage } from "./rewind";
import { DecisionCard } from "./decisions";
import { dollarsToMicros, money, spendPercent } from "./words";
import { activity, awayFor, AWAY_HONEST_MINUTES, headline, maskedWords, openPuts, parts, pausedTitle, pausedWords, stateTone, tally, type Row } from "./workWords";

/**
 * What the inside of a project draws: the conversation with the agent, each
 * step as it happens, the check and its evidence, what changed, the budget,
 * the files and the history. Nothing is fetched in here; ``ProjectPage``
 * does that and hands these what to show and what to call.
 */

const card = "rounded-card border border-[var(--border)] bg-[var(--surface)]";
const muted = "text-[var(--text-muted)]";
const mono = "font-mono text-[12.5px] leading-relaxed";

// ------------------------------------------------------------------ the budget

export function BudgetMeter({ spentMicros, budgetMicros }: { spentMicros: number; budgetMicros: number }) {
  const p = { spent_micros: spentMicros, budget_micros: budgetMicros };
  const pct = spendPercent(p);
  return (
    <div className="min-w-0" data-testid="budget-meter">
      <div
        role="progressbar"
        aria-label="Budget used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--hover)]"
      >
        <div className={cn("h-full rounded-full", pct >= 90 ? "bg-[var(--danger)]" : "bg-[var(--accent)]")} style={{ width: `${pct}%` }} />
      </div>
      <p className={cn("mt-1 text-xs", muted)}>
        {spentMicros > 0 ? money(spentMicros) : "$0.00"} of {money(budgetMicros)} used
      </p>
    </div>
  );
}

/** The run stopped because the budget is used up: raise it, or stop here. */
export function BudgetGate({
  gate,
  budgetMicros,
  spentMicros,
  busy,
  error,
  onRaise,
  onStop,
}: {
  gate: Gate;
  budgetMicros: number;
  spentMicros: number;
  busy: boolean;
  error: string | null;
  onRaise: (micros: number) => void;
  onStop: () => void;
}) {
  const now = gate.payload.budget_micros ?? budgetMicros;
  const [typed, setTyped] = useState(() => ((now * 2) / 1_000_000).toFixed(2));
  const micros = dollarsToMicros(typed);
  const ok = micros !== null && micros > now;
  return (
    <form
      data-testid="budget-gate"
      className="rounded-card border border-[var(--warning-border)] bg-[var(--warning-bg)] p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok && !busy) onRaise(micros);
      }}
    >
      <p className="text-sm font-semibold text-[var(--text)]">The budget is used up</p>
      <p className="mt-1 text-sm text-[var(--text)]">
        This project has spent {spentMicros > 0 ? money(spentMicros) : "$0.00"} of its {money(now)} budget
        {typeof gate.payload.needed_micros === "number" && gate.payload.needed_micros > 0 ? `, and the next step is expected to cost about ${money(gate.payload.needed_micros)}, which is more than is left` : ", and the next step could go over it"}
        . Nothing more is spent until you say so. What was done so far is kept.
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <div>
          <label htmlFor={`raise-${gate.id}`} className="mb-1 block text-xs font-medium text-[var(--text)]">
            New budget (US dollars)
          </label>
          <div className="relative w-36">
            <span aria-hidden className={cn("pointer-events-none absolute left-3 top-1/2 -translate-y-1/2", muted)}>
              $
            </span>
            <input
              id={`raise-${gate.id}`}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              inputMode="decimal"
              autoComplete="off"
              className="h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] pl-7 pr-3 text-[16px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        </div>
        <Button type="submit" variant="primary" disabled={!ok} loading={busy}>
          Raise the budget and carry on
        </Button>
        <Button type="button" onClick={onStop} disabled={busy}>
          Stop here
        </Button>
      </div>
      {!ok && typed.trim() !== "" && <p className={cn("mt-2 text-xs", muted)}>Give an amount higher than {money(now)}.</p>}
      {error && (
        <p role="alert" className="mt-2 text-sm text-[var(--danger)]">
          {error}
        </p>
      )}
    </form>
  );
}

/** Check commands found in the folder's own files, offered to a project that has none. One tap saves one. */
export function CheckSuggestions({
  suggestions,
  busy,
  onChoose,
  onDismiss,
}: {
  suggestions: CheckSuggestion[];
  busy: boolean;
  onChoose: (command: string) => void;
  onDismiss: () => void;
}) {
  if (suggestions.length === 0) return null;
  return (
    <div data-testid="check-suggestions" className={cn(card, "mb-2 p-3")}>
      <p className="text-sm font-medium text-[var(--text)]">Add a check?</p>
      <p className={cn("mt-0.5 text-xs", muted)}>
        This project has no check yet, so work is marked "not checked". Promptly can run one itself after each request and tell you whether it passed. Found
        in this folder's files:
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {suggestions.map((s) => (
          <button
            key={s.command}
            type="button"
            disabled={busy}
            title={s.why}
            onClick={() => onChoose(s.command)}
            className="min-h-[36px] rounded-full border border-[var(--accent)] px-3 font-mono text-[13px] text-[var(--text)] hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50"
          >
            {s.command}
          </button>
        ))}
        <button type="button" disabled={busy} onClick={onDismiss} className={cn("min-h-[36px] px-2 text-xs font-medium hover:underline", muted)}>
          Not now
        </button>
      </div>
    </div>
  );
}

/** The honest "your computer isn't there" state: since exactly when, and what happens to the work. */
export function Away({ name, working, since, now }: { name: string | null; working: boolean; since?: string | null; now?: number }) {
  const gone = awayFor(since, now);
  const long = gone !== null && gone.minutes >= AWAY_HONEST_MINUTES;
  return (
    <div
      role="status"
      data-testid="computer-away"
      data-long={long ? "yes" : "no"}
      className={cn("flex items-start gap-3 rounded-card border p-3", long && working ? "border-[var(--warning-border)] bg-[var(--warning-bg)]" : "border-[var(--border)] bg-[var(--hover)]")}
    >
      <WifiOff className={cn("mt-0.5 h-4 w-4 shrink-0", muted)} aria-hidden />
      <div className="min-w-0 text-sm">
        <p className="font-medium text-[var(--text)]">
          {name ?? "The computer"} {gone ? (long ? `has been away since ${gone.at} (${gone.long})` : `went away at ${gone.at}`) : "is away"}
        </p>
        <p className={long && working ? "text-[var(--text)]" : muted}>
          {working
            ? long
              ? "The work is waiting for it. Nothing is lost and nothing more is spent meanwhile. A command that was already running there keeps running. The work carries on by itself when the computer is back: wake it, or open Promptly Desktop on it."
              : "Nothing more can be done in the folder until it is back. A command that was already running there keeps running. The work carries on by itself when the computer reconnects."
            : "Promptly can't reach the folder right now. Open Promptly Desktop on that computer. You can still read everything here."}
        </p>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ one step

function Output({ text, live }: { text: string; live?: boolean }) {
  if (!text) return live ? <p className={cn("px-3 py-2 text-xs", muted)}>No output yet.</p> : null;
  return (
    <pre
      data-testid="command-output"
      className={cn(mono, "max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)]")}
    >
      {text}
    </pre>
  );
}

const ICONS: Record<Row["icon"], ReactNode> = {
  read: <FileIcon className="h-3.5 w-3.5" aria-hidden />,
  search: <Search className="h-3.5 w-3.5" aria-hidden />,
  edit: <Pencil className="h-3.5 w-3.5" aria-hidden />,
  run: <Terminal className="h-3.5 w-3.5" aria-hidden />,
  check: <Check className="h-3.5 w-3.5" aria-hidden />,
  note: <HistoryIcon className="h-3.5 w-3.5" aria-hidden />,
};

export function RowView({ row, output, onRewind, putting }: { row: Row; output: string | undefined; onRewind?: (row: Row) => void; putting?: Record<string, string> }) {
  const running = row.state === "running";
  const hasBody = row.kind === "command" && (running || !!row.output);
  const [open, setOpen] = useState<boolean | null>(null);
  // A running command shows its output without being asked; a finished one that failed stays open.
  const shown = open ?? (running || row.state === "failed");
  if (row.kind === "words") {
    return <Words text={row.text} />;
  }
  if (row.kind === "note") {
    return (
      <p className={cn("text-xs", muted)} data-testid={row.note === "putting" ? "putting" : undefined} role={row.note === "putting" ? "status" : undefined}>
        {row.text}
      </p>
    );
  }
  if (row.kind === "message") {
    // The owner's own words, on the owner's side, with what became of them.
    return (
      <div className="flex flex-col items-end gap-1" data-testid="sent-message" data-state={row.sent} data-from={row.from ?? "you"}>
        {/* What the owner typed in the project's own box can be rewound from: to the start of the request it was sent into. */}
        <OwnMessage steer onRewind={onRewind && !row.from ? () => onRewind(row) : undefined}>
          <p className="max-w-[88%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-[var(--hover)] px-4 py-2.5 text-[15px] text-[var(--text)]">{row.text}</p>
        </OwnMessage>
        <SentAttachments items={row.attachments} putting={putting} />
        <p className={cn("max-w-[88%] text-right text-xs", muted)}>{row.detail}</p>
      </div>
    );
  }
  return (
    <div className={cn(card, "overflow-hidden")} data-testid="step" data-state={row.state}>
      <button
        type="button"
        disabled={!hasBody}
        onClick={() => setOpen(!shown)}
        aria-expanded={hasBody ? shown : undefined}
        className={cn("flex w-full items-center gap-2 px-3 py-2 text-left text-sm", hasBody && "hover:bg-[var(--hover)]")}
      >
        <span className={cn("shrink-0", muted)}>{ICONS[row.icon]}</span>
        <span className={cn("min-w-0 flex-1 truncate text-[var(--text)]", row.code && "font-mono text-[13px]")}>
          {row.text}
        </span>
        {row.detail && <span className={cn("shrink-0 text-xs", row.state === "failed" ? "text-[var(--danger)]" : muted)}>{row.detail}</span>}
        {running ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" aria-label="Working" />
        ) : row.state === "failed" ? (
          <X className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" aria-label="Didn't work" />
        ) : (
          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" aria-label="Done" />
        )}
        {hasBody && (shown ? <ChevronDown className={cn("h-3.5 w-3.5 shrink-0", muted)} aria-hidden /> : <ChevronRight className={cn("h-3.5 w-3.5 shrink-0", muted)} aria-hidden />)}
      </button>
      {row.error && <p className="border-t border-[var(--border)] px-3 py-2 text-xs text-[var(--danger)]">{row.error}</p>}
      {row.masked ? (
        <p data-testid="masked" className={cn("flex items-start gap-1.5 border-t border-[var(--border)] px-3 py-2 text-xs", muted)}>
          <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {maskedWords(row.masked)}
        </p>
      ) : null}
      {hasBody && shown && <Output text={running ? (output ?? "") : (row.output ?? "")} live={running} />}
    </div>
  );
}

// ------------------------------------------------------------------ the summary (built by code)

const TONE: Record<ReturnType<typeof stateTone>, string> = {
  good: "border-[var(--success)]/40 bg-[var(--success)]/10",
  bad: "border-[var(--danger-border)] bg-[var(--danger-bg)]",
  plain: "border-[var(--border)] bg-[var(--hover)]",
  warn: "border-[var(--warning-border)] bg-[var(--warning-bg)]",
};

function Change({ f, onOpen }: { f: ChangedFile; onOpen?: (path: string) => void }) {
  const word = { added: "new", modified: "changed", deleted: "deleted" }[f.change];
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen?.(f.path)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
      >
        <FileDiff className={cn("h-3.5 w-3.5 shrink-0", muted)} aria-hidden />
        <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-[var(--text)]">{f.path}</span>
        <span className={cn("shrink-0 text-xs", muted)}>{word}</span>
        {f.change !== "deleted" && typeof f.added === "number" && <span className="shrink-0 font-mono text-xs text-[var(--success)]">+{f.added}</span>}
        {f.change !== "added" && typeof f.removed === "number" && <span className="shrink-0 font-mono text-xs text-[var(--danger)]">−{f.removed}</span>}
      </button>
    </li>
  );
}

export function SummaryCard({
  turn,
  summary,
  onOpenChange,
  crew,
  dockerOff,
}: {
  turn: Turn;
  summary: TurnSummary;
  /** For a Docker project whose sandbox couldn't be used on this computer: the way to make it an ordinary project (drawn by the caller). */
  dockerOff?: ReactNode;
  onOpenChange?: (path: string) => void;
  /** With a crew: each job's record and the cost by model, drawn by the caller. */
  crew?: ReactNode;
}) {
  const [showTail, setShowTail] = useState(summary.state === "check_failed");
  const h = headline(summary);
  const check = summary.check;
  // A prompt stopped while it was paused has a summary with only its state: nothing was asked of the computer.
  const files = summary.files ?? null;
  return (
    <section data-testid="summary" data-state={summary.state} aria-label="What was done" className="flex flex-col gap-3">
      <div className={cn("rounded-card border p-3", TONE[stateTone(summary.state)])}>
        <p className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
          {summary.state === "checked" ? (
            <Check className="h-4 w-4 text-[var(--success)]" aria-hidden />
          ) : summary.state === "check_failed" || summary.state === "failed" ? (
            <AlertTriangle className="h-4 w-4 text-[var(--danger)]" aria-hidden />
          ) : (
            <CircleSlash className={cn("h-4 w-4", muted)} aria-hidden />
          )}
          {h.title}
        </p>
        <p className="mt-1 text-sm text-[var(--text)]">{h.body}</p>
        {summary.error && <p className="mt-1 text-sm text-[var(--text)]">{summary.error}</p>}
        {summary.error && summary.error_detail && (
          <details className="mt-1.5 text-xs" data-testid="error-detail">
            <summary className="cursor-pointer font-medium text-[var(--accent-text,var(--accent))] hover:underline">Details</summary>
            <p className={cn("mt-1", muted)}>What the computer said, word for word:</p>
            <pre className={cn(mono, "mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--bg)] p-2 text-[var(--text)]")}>{summary.error_detail}</pre>
          </details>
        )}
        {(summary.error_code === "docker_unavailable" || summary.error_code === "docker_old") && dockerOff}
        {check && check.ran > 0 && (
          <div className="mt-2 text-xs text-[var(--text)]">
            <p>
              <span className={muted}>{(check.parts ?? []).length > 1 ? `${(check.parts ?? []).length} checks, run by Promptly in order. The one that decided it:` : "Check, run by Promptly:"}</span>{" "}
              <code className="font-mono">{(check.parts ?? []).length > 1 ? ((check.parts ?? []).find((p) => p.ran && !p.passed)?.command ?? "all passed") : check.command}</code>
              {" · "}
              {check.timed_out ? "ran out of time" : `exit code ${check.exit ?? "unknown"}`}
              {check.passed_on_rerun && " · passed on the second run"}
              {check.fix_rounds > 0 && ` · sent back to be fixed ${check.fix_rounds === 1 ? "once" : `${check.fix_rounds} times`}`}
            </p>
            {(check.parts ?? []).length > 1 && (
              <ol className="mt-1.5 flex flex-col gap-0.5" data-testid="check-parts" aria-label="Each check">
                {(check.parts ?? []).map((p, i) => (
                  <li key={i} className="flex items-baseline gap-1.5">
                    <span className={muted}>{i + 1}.</span>
                    <code className="min-w-0 break-all font-mono">{p.command}</code>
                    <span className={cn("shrink-0", !p.ran ? muted : p.passed ? "text-[var(--success)]" : "text-[var(--danger)]")}>
                      {!p.ran ? "not run" : p.passed ? "passed" : p.timed_out ? "ran out of time" : `did not pass (exit ${p.exit ?? "unknown"})`}
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {check.passed && !check.after_last_change && <p className="mt-1">The folder changed after the check ran, so this pass doesn't count.</p>}
            {check.tail && (
              <button type="button" onClick={() => setShowTail(!showTail)} className="mt-1 font-medium text-[var(--accent-text,var(--accent))] hover:underline">
                {showTail ? "Hide the check's output" : "Show the check's output"}
              </button>
            )}
          </div>
        )}
        {check && showTail && check.tail && (
          <pre data-testid="check-output" className={cn(mono, "mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--bg)] p-2 text-[var(--text)]")}>
            {check.tail}
          </pre>
        )}
        {(summary.flags ?? []).map((f) => (
          <p key={f.code} className="mt-2 flex items-start gap-1.5 text-xs text-[var(--text)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warning)]" aria-hidden />
            {f.code === "changed_check_files"
              ? `This run changed files its own check uses (${(f.files ?? []).slice(0, 4).join(", ")}${(f.files ?? []).length > 4 ? ", …" : ""}). A check can be made to pass by weakening it: look at those changes.`
              : f.code === "changed_rules"
                ? "This run changed PROMPTLY.md, the rules the AI is given. Read the change."
                : f.code}
          </p>
        ))}
      </div>

      {crew && (
        // With a crew: each job's record and the cost by model, a tap away. The crew panel has the jobs while they run.
        <details data-testid="summary-crew" className="group">
          <summary className="cursor-pointer list-none rounded-lg px-1 py-1 text-xs font-medium text-[var(--accent-text,var(--accent))] hover:underline">
            {`Each job and what it cost (${(summary.jobs ?? []).length} job${(summary.jobs ?? []).length === 1 ? "" : "s"})`}
          </summary>
          <div className="mt-2 flex flex-col gap-3">{crew}</div>
        </details>
      )}

      <div className={cn(card, "overflow-hidden")} data-testid="changes">
        <p className="px-3 pt-2.5 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
          {summary.not_started ? "Nothing was changed" : files === null ? "What changed" : files.length === 0 ? "No files were changed" : `${files.length} file${files.length === 1 ? "" : "s"} changed`}
        </p>
        {summary.not_started ? (
          <p className={cn("px-3 pb-3 pt-1 text-sm", muted)} data-testid="not-started">
            {summary.not_started === "sandbox"
              ? "The sandbox never started, so nothing was run and nothing in the folder was touched."
              : "This ended before any work began, so nothing in the folder was touched."}
          </p>
        ) : files === null ? (
          <p className={cn("px-3 pb-3 pt-1 text-sm", muted)}>
            {summary.files === null ? "The computer was away when this ended, so what changed isn't known here." : "This was stopped while it was paused, so what it had changed by then wasn't listed. The History tab's rewind still takes it back."}
          </p>
        ) : (
          <ul className="py-1">
            {files.map((f) => (
              <Change key={f.path} f={f} onOpen={onOpenChange} />
            ))}
          </ul>
        )}
        <p className={cn("border-t border-[var(--border)] px-3 py-2 text-xs", muted)}>
          {tally(summary, turn)}
          {(summary.over_hold_micros ?? 0) > 0 && ` · replies ran ${money(summary.over_hold_micros ?? 0)} past what was set aside for them (counted in the cost)`}
        </p>
      </div>

      {summary.words && (
        <div data-testid="closing-words">
          <p className={cn("mb-1 text-xs font-semibold uppercase tracking-wide", muted)}>
            {summary.jobs ? "What the orchestrator said (its own words, not checked)" : "What the AI said (its own words, not checked)"}
          </p>
          <Words text={summary.words} />
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ one prompt

export const TurnView = memo(function TurnView({
  turn,
  steps,
  output,
  writing,
  gate,
  online,
  computerName,
  awaySince,
  budgetMicros,
  spentMicros,
  busy,
  error,
  onStop,
  onCarryOn,
  onRaise,
  onOpenChange,
  crewStatus,
  summaryCrew,
  asks = [],
  answering,
  onAnswer,
  openSteps,
  onRewind,
  puts,
  dockerOff,
  onOpenPreview,
}: {
  /** Open the Preview pane (from the slim line where the AI started a preview). */
  onOpenPreview?: () => void;
  /** Files on their way into the project folder for this prompt, and how far each has got (live). */
  puts?: Record<string, { sent: number; size: number }>;
  /** "Turn off Docker for this project", shown beside a failure that says Docker can't be used on this computer. */
  dockerOff?: ReactNode;
  /** Rewind from one of the owner's messages: the prompt itself, or one sent while it worked (``steer``). */
  onRewind?: (what: { text: string; attachments: Attached[]; steer: boolean }) => void;
  /** Start with every "N steps" line open (the step-by-step log in full). */
  openSteps?: boolean;
  /** With a crew: one slim line saying what the crew is doing (the jobs themselves are in the crew panel). */
  crewStatus?: ReactNode;
  /** The decisions asked of the owner (the conversation's; a card is drawn where each was asked). */
  asks?: Ask[];
  answering?: boolean;
  onAnswer?: (answer: AskAnswer) => void;
  /** With a crew: each job's record and the cost by model, for the summary. */
  summaryCrew?: ReactNode;
  /** When the computer went away, if it is away (ISO time). */
  awaySince?: string | null;
  turn: Turn;
  steps: Step[];
  output: Record<string, string>;
  writing: string | undefined;
  gate: Gate | null;
  online: boolean;
  computerName: string | null;
  budgetMicros: number;
  spentMicros: number;
  busy: boolean;
  error: string | null;
  onStop: () => void;
  onCarryOn: () => void;
  onRaise: (gate: Gate, micros: number) => void;
  onOpenChange?: (path: string) => void;
}) {
  // Worked out again only when this prompt's steps (or its files on their way) change.
  const all = useMemo(() => activity(steps, turn, puts), [steps, turn, puts]);
  const putting = useMemo(() => openPuts(steps, turn, puts), [steps, turn, puts]);
  const ended = turn.status === "done" || turn.status === "stopped" || turn.status === "failed";
  const running = turn.status === "running";
  // Why it paused, in the run's own words (written by code on the server): shown in the box with the buttons, not twice.
  const pauseNote = turn.status === "paused" && all.length && all[all.length - 1].note === `paused_${turn.pause_reason}` ? all[all.length - 1] : null;
  const rows = pauseNote ? all.slice(0, -1) : all;
  const title = turn.status === "paused" ? pausedTitle(turn.pause_reason) : null;
  // Its closing words are shown under the summary, not twice.
  const shown = ended && turn.summary?.words ? rows.filter((r, i) => !(r.kind === "words" && i === rows.map((x) => x.kind).lastIndexOf("words") && r.text === turn.summary?.words)) : rows;
  // A message can be rewound from when there is a saved point to go back to (or the work is still going: it is stopped first).
  const canRewind = !!onRewind && !turn.rewound && (turn.has_checkpoint || !ended);
  const rewindRow = canRewind ? (row: Row) => onRewind?.({ text: row.text, attachments: row.attachments ?? [], steer: true }) : undefined;
  return (
    <article data-testid="turn" data-status={turn.status} className={cn("flex flex-col gap-3", turn.rewound && "opacity-50")} aria-label={`Prompt ${turn.seq}`}>
      <OwnMessage steer={false} onRewind={canRewind ? () => onRewind?.({ text: turn.prompt, attachments: turn.attachments ?? [], steer: false }) : undefined} testId="own-prompt">
        <p className="max-w-[88%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-[var(--hover)] px-4 py-2.5 text-[15px] text-[var(--text)]">{turn.prompt}</p>
      </OwnMessage>
      <SentAttachments items={turn.attachments} putting={putting} />
      {turn.rewound && (
        <p className={cn("flex items-center gap-1.5 text-xs", muted)}>
          <Undo2 className="h-3.5 w-3.5" aria-hidden /> Taken back by a rewind. The folder no longer has this work; it is kept here to read.
        </p>
      )}
      {parts(shown).map((part) =>
        part.kind === "steps" ? (
          // The step-by-step log: one line that opens, so the conversation stays a conversation.
          <StepsGroup key={part.key} rows={part.rows} live={running} startOpen={openSteps}>
            {(row) => <RowView key={row.key} row={row} output={row.requestId ? output[row.requestId] : undefined} />}
          </StepsGroup>
        ) : part.row.kind === "asked" ? (
          <div key={part.row.key} className="flex flex-col gap-2" data-testid="asked">
            {(part.row.asks ?? []).map((id) => {
              const ask = asks.find((a) => a.id === id);
              return ask ? <DecisionCard key={id} ask={ask} busy={answering} onAnswer={(a) => onAnswer?.(a)} /> : null;
            })}
          </div>
        ) : part.row.kind === "preview" ? (
          <PreviewLine key={part.row.key} text={part.row.text} onOpen={turn.rewound ? undefined : onOpenPreview} />
        ) : (
          <RowView key={part.row.key} row={part.row} output={part.row.requestId ? output[part.row.requestId] : undefined} onRewind={rewindRow} putting={putting} />
        )
      )}
      {running && writing && <Words text={writing} />}
      {!ended && crewStatus}

      {running && (
        <div className="flex flex-col gap-2">
          {!online && <Away name={computerName} working since={awaySince} />}
          <div className="flex items-center gap-3">
            <span className={cn("flex items-center gap-2 text-sm", muted)} role="status">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" aria-hidden /> {online ? "Working…" : "Waiting for your computer…"}
            </span>
            <Button size="sm" onClick={onStop} disabled={busy} leftIcon={<Square className="h-3 w-3" />}>
              Stop
            </Button>
          </div>
        </div>
      )}

      {turn.status === "paused" && turn.pause_reason === "budget" && gate && !turn.rewound && (
        <BudgetGate gate={gate} budgetMicros={budgetMicros} spentMicros={spentMicros} busy={busy} error={error} onRaise={(m) => onRaise(gate, m)} onStop={onStop} />
      )}
      {(turn.status === "paused" || turn.status === "interrupted") && !(turn.pause_reason === "budget" && gate) && !turn.rewound && (
        <div
          data-testid="paused"
          data-reason={turn.pause_reason ?? turn.status}
          className={cn("flex flex-col gap-2", title && "rounded-card border border-[var(--warning-border)] bg-[var(--warning-bg)] p-4")}
        >
          {title && <p className="text-sm font-semibold text-[var(--text)]">{title}</p>}
          {turn.pause_reason === "computer" ? (
            <Away name={computerName} working since={online ? null : awaySince} />
          ) : (
            <p className="text-sm text-[var(--text)]">{title && pauseNote ? pauseNote.text : pausedWords(turn)}</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {turn.pause_reason !== "computer" && turn.pause_reason !== "decision" && (
              <Button size="sm" variant="primary" onClick={onCarryOn} loading={busy} disabled={!online}>
                Continue
              </Button>
            )}
            <Button size="sm" onClick={onStop} disabled={busy}>
              Stop here
            </Button>
            {turn.pause_reason === "decision" && <span className={cn("text-xs", muted)}>Answer above the message box and it carries on by itself.</span>}
            {!online && turn.pause_reason !== "computer" && turn.pause_reason !== "decision" && <span className={cn("text-xs", muted)}>Your computer needs to be connected first.</span>}
          </div>
          {error && (
            <p role="alert" className="text-sm text-[var(--danger)]">
              {error}
            </p>
          )}
        </div>
      )}

      {ended && turn.summary && <SummaryCard turn={turn} summary={turn.summary} onOpenChange={turn.rewound ? undefined : onOpenChange} crew={summaryCrew} dockerOff={turn.rewound ? undefined : dockerOff} />}
      {turn.status === "failed" && !turn.rewound && (
        <div className="flex items-center gap-2">
          <Button size="sm" variant="primary" onClick={onCarryOn} loading={busy} disabled={!online}>
            Continue
          </Button>
        </div>
      )}
    </article>
  );
});

// ------------------------------------------------------------------ a file's differences

export function Patch({ text }: { text: string }) {
  if (!text.trim()) return <p className={cn("text-sm", muted)}>No differences to show.</p>;
  return (
    <pre data-testid="patch" className={cn(mono, "max-h-[65vh] overflow-auto rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2")}>
      {text.split("\n").map((line, i) => (
        <span
          key={i}
          className={cn(
            "block whitespace-pre-wrap break-words",
            line.startsWith("+") && !line.startsWith("+++") && "bg-[var(--success)]/15 text-[var(--text)]",
            line.startsWith("-") && !line.startsWith("---") && "bg-[var(--danger-bg)] text-[var(--text)]",
            (line.startsWith("@@") || line.startsWith("+++") || line.startsWith("---")) && muted
          )}
        >
          {line || " "}
        </span>
      ))}
    </pre>
  );
}

// ------------------------------------------------------------------ the folder's files

export function FileTree({
  byFolder,
  open,
  loading,
  changed,
  selected,
  onToggle,
  onOpen,
}: {
  /** Folder path ("" is the top) to what is directly in it, once loaded. */
  byFolder: Record<string, TreeEntry[] | undefined>;
  open: Set<string>;
  loading: Set<string>;
  changed: Set<string>;
  selected: string | null;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
}) {
  const level = (folder: string, depth: number): ReactNode => {
    const entries = byFolder[folder];
    if (!entries) return loading.has(folder) ? <li className={cn("px-3 py-1 text-xs", muted)}>Loading…</li> : null;
    if (entries.length === 0) return <li className={cn("py-1 text-xs", muted)} style={{ paddingLeft: 12 + depth * 14 }}>Empty</li>;
    // Folders first, then files, each by name.
    const sorted = [...entries].sort((a, b) => Number(b.dir) - Number(a.dir) || a.path.localeCompare(b.path));
    return sorted.map((e) => {
      const name = e.path.split("/").pop() ?? e.path;
      const isOpen = open.has(e.path);
      return (
        <li key={e.path}>
          <button
            type="button"
            onClick={() => (e.dir ? onToggle(e.path) : onOpen(e.path))}
            aria-expanded={e.dir ? isOpen : undefined}
            style={{ paddingLeft: 12 + depth * 14 }}
            className={cn(
              "flex min-h-[36px] w-full items-center gap-1.5 pr-3 text-left text-sm hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]",
              selected === e.path && "bg-[var(--hover)]"
            )}
          >
            {e.dir ? (
              isOpen ? <FolderOpen className={cn("h-4 w-4 shrink-0", muted)} aria-hidden /> : <FolderIcon className={cn("h-4 w-4 shrink-0", muted)} aria-hidden />
            ) : (
              <FileIcon className={cn("h-4 w-4 shrink-0", muted)} aria-hidden />
            )}
            <span className="min-w-0 flex-1 truncate text-[var(--text)]">{name}</span>
            {changed.has(e.path) && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" title="Changed by the last prompt" aria-label="Changed by the last prompt" />}
          </button>
          {e.dir && isOpen && <ul>{level(e.path, depth + 1)}</ul>}
        </li>
      );
    });
  };
  return (
    <ul data-testid="file-tree" className="py-1">
      {level("", 0)}
    </ul>
  );
}

// ------------------------------------------------------------------ history and rewind

export function HistoryList({
  history,
  busy,
  onRewind,
  onUndo,
}: {
  history: History;
  busy: boolean;
  onRewind: (turnId: string, prompt: string) => void;
  onUndo: () => void;
}) {
  const stateWord: Record<string, string> = {
    checked: "check passed",
    check_failed: "check did not pass",
    not_checked: "not checked",
    stopped: "stopped",
    failed: "didn't finish",
  };
  return (
    <div data-testid="history" className="flex flex-col gap-3">
      {history.can_undo && (
        <div className={cn(card, "flex flex-wrap items-center justify-between gap-2 p-3")}>
          <p className="text-sm text-[var(--text)]">The folder was rewound. You can put it back as it was just before.</p>
          <Button size="sm" onClick={onUndo} loading={busy} leftIcon={<Undo2 className="h-3.5 w-3.5" />}>
            Undo the rewind
          </Button>
        </div>
      )}
      {history.turns.length === 0 ? (
        <p className={cn("text-sm", muted)}>Nothing has been asked in this project yet.</p>
      ) : (
        <ul className={cn(card, "divide-y divide-[var(--border)]")}>
          {history.turns.map((t) => (
            <li key={t.id} className={cn("flex flex-col gap-1.5 p-3", t.rewound && "opacity-50")} data-testid="history-row">
              <p className="line-clamp-2 break-words text-sm text-[var(--text)]">{t.prompt}</p>
              {(t.messages ?? []).length > 0 && (
                <ul className="flex flex-col gap-1 border-l-2 border-[var(--border)] pl-2.5" data-testid="history-messages" aria-label="Sent while it was working">
                  {(t.messages ?? []).map((m, i) => (
                    <li key={i} className="text-xs">
                      <span className="line-clamp-2 break-words text-[var(--text)]">{m.text}</span>
                      <span className={muted}>
                        {m.state === "read"
                          ? "sent while it worked"
                          : m.state === "new_prompt"
                            ? "sent while it worked; asked as the next prompt"
                            : m.state === "not_read"
                              ? "sent while it worked; not read"
                              : "sent while it worked; not read yet"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className={cn("text-xs", muted)}>
                {t.created_at ? new Date(t.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : ""}
                {" · "}
                {t.rewound ? "taken back by a rewind" : t.status === "done" ? (stateWord[t.state ?? ""] ?? "finished") : (stateWord[t.status] ?? (t.status === "running" ? "working now" : "paused"))}
                {" · "}
                {t.files} file{t.files === 1 ? "" : "s"} changed
              </p>
              {t.can_rewind && (
                <div>
                  <Button size="sm" onClick={() => onRewind(t.id, t.prompt)} disabled={busy} leftIcon={<HistoryIcon className="h-3.5 w-3.5" />}>
                    Rewind to here
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ what the AI is always told

export function MemoryPanel({ memory, onStrike }: { memory: Memory; onStrike: (id: string, struck: boolean) => void }) {
  const open = memory.work.filter((w) => !w.done);
  return (
    <div data-testid="memory" className="flex flex-col gap-3">
      <p className={cn("text-xs", muted)}>
        The AI is given three things at every step: your rules (the file {memory.rules_file} in the project folder, if there is one), the decisions below, and
        the list of what is still to do.
      </p>
      <div>
        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Still to do</p>
        {open.length === 0 ? (
          <p className={cn("text-sm", muted)}>Nothing is listed.</p>
        ) : (
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-[var(--text)]">
            {open.map((w) => (
              <li key={w.id}>{w.text}</li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Decisions</p>
        {memory.decisions.length === 0 ? (
          <p className={cn("text-sm", muted)}>None recorded yet.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {memory.decisions.map((d) => (
              <li key={d.id} className="flex items-start justify-between gap-2 text-sm">
                <span className={cn("min-w-0 break-words", d.struck ? cn("line-through", muted) : "text-[var(--text)]")}>
                  {d.n}. {d.text}
                </span>
                <button type="button" onClick={() => onStrike(d.id, !d.struck)} className="shrink-0 text-xs font-medium text-[var(--accent-text,var(--accent))] hover:underline">
                  {d.struck ? "Put back" : "Strike"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
