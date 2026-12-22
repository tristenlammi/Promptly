import { Copy, ScrollText, SquareTerminal } from "lucide-react";
import { IconButton } from "@/components/ui";
import { useOpenRequests } from "@/features/approvals";
import { cn } from "@/lib/cn";
import { duration } from "@/lib/format";
import type { Item } from "@/protocol";
import { copyText } from "../model/actions";
import { stripAnsi } from "../model/ansi";
import { defaultExpanded, useExpanded } from "../model/collapse";
import { firstLine } from "../model/describe";
import { Inset, RowShell } from "../parts/RowShell";
import { TerminalOutput } from "../parts/TerminalOutput";

type Kind = Extract<Item["kind"], { type: "command" }>;

/** A shell command: one line (command, exit code, time) that opens to its output. */
export function Command({ item }: { item: Item }) {
  const k = item.kind as Kind;
  const [open, toggle] = useExpanded(item.id, defaultExpanded(item));
  const running = item.status === "in_progress";
  // The agent names a command before it asks leave to run it. Until the person says yes it
  // has not started, so it must not read as running.
  const requests = useOpenRequests(item.thread_id);
  const awaitingYes =
    running &&
    requests.some((r) => r.kind.type === "approval" && r.kind.request.type === "command" && r.kind.request.command === k.command);
  const failed = item.status === "failed" || (k.exit_code !== null && k.exit_code !== 0);
  return (
    <RowShell
      icon={<SquareTerminal />}
      label={`Command: ${k.command}`}
      title={
        <span className={cn("font-mono text-[12px]", failed ? "text-danger-text" : running ? undefined : "text-fg")}>
          <span className="select-none text-fg-subtle">$ </span>
          {firstLine(k.command)}
        </span>
      }
      meta={
        <>
          {k.exit_code !== null ? (
            <span className={k.exit_code === 0 ? "text-fg-subtle" : "font-medium text-danger-text"}>
              {k.exit_code === 0 ? "exit 0" : `exit ${k.exit_code}`}
            </span>
          ) : null}
          {k.duration_ms !== null ? <span>{duration(k.duration_ms)}</span> : null}
          {awaitingYes ? <span className="text-warning-text">Waiting for your yes</span> : null}
        </>
      }
      status={item.status === "failed" || awaitingYes ? undefined : item.status}
      open={open}
      onToggle={toggle}
      actions={
        <>
          <IconButton size="xs" label="Copy command" icon={<Copy />} onClick={() => void copyText(k.command, "Command copied")} />
          {k.output ? (
            <IconButton size="xs" label="Copy output" icon={<ScrollText />} onClick={() => void copyText(stripAnsi(k.output), "Output copied")} />
          ) : null}
        </>
      }
    >
      <Inset>
        {k.cwd || k.command.includes("\n") ? (
          <div className="border-b border-border-subtle px-3 py-1.5 font-mono text-2xs text-fg-subtle">
            {k.command.includes("\n") ? <pre className="mb-1 whitespace-pre-wrap text-fg-muted">{k.command}</pre> : null}
            {k.cwd ? <span>in {k.cwd}</span> : null}
          </div>
        ) : null}
        {k.output ? (
          <TerminalOutput text={k.output} streaming={running} />
        ) : (
          <div className="px-3 py-2 text-xs text-fg-subtle italic">{awaitingYes ? "Not started: it runs when you approve it." : running ? "Waiting for output…" : "No output"}</div>
        )}
      </Inset>
    </RowShell>
  );
}
