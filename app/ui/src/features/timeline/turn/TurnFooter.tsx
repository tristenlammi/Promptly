import { isBrowserChat } from "@/lib/browserChat";
import { ChevronsDownUp, ChevronsUpDown, CircleAlert, CircleStop, FileDiff, GitFork, History } from "lucide-react";
import { memo, useEffect, useState } from "react";
import { Button, IconButton, Spinner } from "@/components/ui";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/format";
import type { Turn } from "@/protocol";
import { forkThread } from "@/features/fork";
import { useItem, useProvider, useRunningTurn, useThread, useThreadDetailStore, useTurn } from "@/stores";
import { showTurnChanges } from "../model/actions";
import { setExpanded } from "../model/collapse";
import { summarizeChanges, turnOutcome, usageText, workingLabel } from "../model/describe";
import { useHelpersUsage } from "@/features/team/usage";
import type { Row } from "../model/rows";
import { LineCounts } from "../items/FileChange";
import { turnCollapseKeys } from "./keys";
import { RewindDialog } from "./RewindDialog";

type FooterRow = Extract<Row, { type: "footer" }>;

/** The quiet line under a turn; while the turn runs, the working indicator. */
export const TurnFooter = memo(function TurnFooter({ threadId, row }: { threadId: string; row: FooterRow }) {
  const turn = useTurn(threadId, row.turnId);
  if (!turn) return <div className="h-2" />;
  if (turn.status === "running") return <Working threadId={threadId} turn={turn} lastItemId={row.lastItemId} />;
  return <Finished threadId={threadId} turn={turn} fileChangeIds={row.fileChangeIds} />;
});

/** Re-renders every second while mounted. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

const SAID_BELOW: ReadonlySet<string> = new Set(["Waiting for you", "Thinking", "Writing"]);

function Working({ threadId, turn, lastItemId }: { threadId: string; turn: Turn; lastItemId: string | null }) {
  const last = useItem(threadId, lastItemId ?? "");
  const now = useNow(true);
  const said = workingLabel(last);
  // The step under way is named by the line above that the steps fold behind.
  const label = SAID_BELOW.has(said.label) ? said.label : "Working";
  const quiet = said.quiet;
  // The row keeps its height whatever it says, so nothing below it jumps.
  return (
    <div className="flex h-9 items-center gap-2 px-1.5 text-sm" role="status" aria-live="polite">
      <span className={cn("flex min-w-0 items-center gap-2 transition-opacity duration-200", quiet && "opacity-0")}>
        <Spinner size="xs" label="Working" className="text-accent-text" />
        <span className="pp-shimmer-text truncate">{label}</span>
        <span className="shrink-0 text-xs tabular-nums text-fg-subtle">{turnOutcome(turn, now).text}</span>
      </span>
    </div>
  );
}

function Finished({ threadId, turn, fileChangeIds }: { threadId: string; turn: Turn; fileChangeIds: readonly string[] }) {
  const changes = useThreadDetailStore((s) => {
    const items = s.details[threadId]?.data?.items;
    const lists = fileChangeIds.map((id) => {
      const k = items?.[id]?.kind;
      return k?.type === "file_change" ? k.changes : [];
    });
    const sum = summarizeChanges(lists);
    return `${sum.files}|${sum.added}|${sum.removed}`;
  });
  const [files, added, removed] = changes.split("|").map(Number) as [number, number, number];
  const anyRunning = useRunningTurn(threadId) !== undefined;
  const [rewinding, setRewinding] = useState(false);
  const outcome = turnOutcome(turn);
  const usage = usageText(turn.usage);
  const helpers = useHelpersUsage(threadId, turn.started_at, turn.completed_at);
  const helpersUsage = usageText(helpers.usage);
  const canRewind = !!turn.checkpoint_before && !anyRunning;
  const thread = useThread(threadId);
  const provider = useProvider(thread?.provider_id);
  // A fork starts from the end of a turn that is over; a side chat has none.
  const canFork = !!provider?.capabilities.fork && !thread?.side_of && !isBrowserChat(thread) && turn.status !== "running" && turn.status !== "failed";

  const expandAll = (value: boolean) => {
    const data = useThreadDetailStore.getState().details[threadId]?.data;
    if (data) setExpanded(turnCollapseKeys(data, turn.id), value);
  };

  return (
    <div className="group/footer flex min-w-0 flex-col gap-1 pt-1 pb-2">
      <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1.5 text-xs text-fg-subtle">
        <span
          className={cn(
            "tabular-nums [&>svg]:mr-1 [&>svg]:inline [&>svg]:align-[-0.125em]",
            outcome.tone === "warning" && "text-warning-text",
            outcome.tone === "danger" && "text-danger-text",
          )}
        >
          {turn.status === "interrupted" ? <CircleStop className="size-3" aria-hidden /> : null}
          {turn.status === "failed" ? <CircleAlert className="size-3" aria-hidden /> : null}
          {outcome.text}
          {turn.status === "failed" && turn.error ? <span className="font-normal">: {turn.error}</span> : null}
        </span>
        {usage && !isBrowserChat(thread) ? (
          <>
            <Dot />
            <span className="tabular-nums">{usage}</span>
          </>
        ) : null}
        {helpersUsage ? (
          <>
            <Dot />
            <span className="tabular-nums" title="What the helpers this turn handed work to used, on top of the turn's own">
              helpers: {helpersUsage}
            </span>
          </>
        ) : null}
        {files > 0 ? (
          <>
            <Dot />
            <button
              type="button"
              onClick={() => showTurnChanges({ threadId, turnId: turn.id })}
              className="inline-flex items-center gap-1.5 rounded-sm text-fg-muted hover:text-fg hover:underline focus-ring"
              title="Show this turn's changes"
            >
              <FileDiff className="size-3" aria-hidden />
              {plural(files, "file")} changed
              <LineCounts added={added} removed={removed} className="text-2xs" />
            </button>
          </>
        ) : null}
        <span className="ml-auto flex items-center gap-0.5 opacity-60 transition-opacity group-hover/footer:opacity-100 focus-within:opacity-100">
          <IconButton size="xs" label="Expand all in this turn" icon={<ChevronsUpDown />} onClick={() => expandAll(true)} />
          <IconButton size="xs" label="Collapse all in this turn" icon={<ChevronsDownUp />} onClick={() => expandAll(false)} />
          {canFork ? (
            <IconButton size="xs" label="Fork the thread from here" icon={<GitFork />} onClick={() => void forkThread(threadId, turn.id)} />
          ) : null}
          {canRewind ? (
            <Button size="sm" variant="ghost" icon={<History />} onClick={() => setRewinding(true)} className="h-6 px-1.5 text-xs">
              Rewind to before this
            </Button>
          ) : null}
        </span>
      </div>
      {rewinding ? <RewindDialog threadId={threadId} turn={turn} open={rewinding} onOpenChange={setRewinding} /> : null}
    </div>
  );
}

function Dot() {
  return (
    <span aria-hidden className="text-border-strong">
      ·
    </span>
  );
}
