import { ChevronRight, FileMinus, FilePlus, FilePen } from "lucide-react";
import { useState } from "react";
import { Button, DiffView, Markdown } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { ApprovalRequest, FileDiff } from "@/protocol";

const SMALL_DIFF = 40;
const FILES_SHOWN = 8;
const TOOL_INPUT_LINES = 14;
const TOOL_INPUT_CHARS = 1500;

function Reason({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return (
    <p className="text-sm text-fg-muted [overflow-wrap:anywhere]">
      <span className="text-fg-subtle">Why: </span>
      {text}
    </p>
  );
}

function FileRow({ file, defaultOpen }: { file: FileDiff; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const Icon = file.change === "added" ? FilePlus : file.change === "deleted" ? FileMinus : FilePen;
  const canExpand = !!file.patch;
  return (
    <div className="overflow-hidden rounded-md border border-border">
      <button
        type="button"
        disabled={!canExpand}
        aria-expanded={canExpand ? open : undefined}
        onClick={() => setOpen((o) => !o)}
        className="focus-ring flex w-full items-start gap-2 bg-subtle px-2 py-1.5 text-left text-xs enabled:hover:bg-hover"
      >
        <ChevronRight className={cn("mt-0.5 size-3.5 shrink-0 text-fg-subtle transition-transform", open && "rotate-90", !canExpand && "opacity-30")} />
        <Icon className="mt-0.5 size-3.5 shrink-0 text-fg-muted" />
        <span className="min-w-0 flex-1 font-mono [overflow-wrap:anywhere]">
          {file.old_path && file.old_path !== file.path ? `${file.old_path} → ` : ""}
          {file.path}
        </span>
        <span className="shrink-0 font-mono">
          <span className="text-diff-add-fg">+{file.added}</span> <span className="text-diff-del-fg">−{file.removed}</span>
        </span>
      </button>
      {open && file.patch ? <DiffView patch={file.patch} path={file.path} maxHeight="320px" /> : null}
      {!canExpand ? (
        <div className="px-2 py-1 text-xs text-fg-subtle">{file.binary ? "Binary file, no preview." : "No preview available."}</div>
      ) : null}
    </div>
  );
}

function FileChanges({ changes }: { changes: FileDiff[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? changes : changes.slice(0, FILES_SHOWN);
  const first = changes[0];
  const firstOpen = !!first?.patch && first.added + first.removed <= SMALL_DIFF;
  return (
    <div className="flex flex-col gap-1.5">
      {shown.map((c, i) => (
        <FileRow key={c.path} file={c} defaultOpen={i === 0 && firstOpen} />
      ))}
      {changes.length > FILES_SHOWN ? (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setAll((a) => !a)}>
          {all ? "Show fewer files" : `Show all ${changes.length} files`}
        </Button>
      ) : null}
    </div>
  );
}

function ToolInput({ input }: { input: unknown }) {
  const [all, setAll] = useState(false);
  const text = JSON.stringify(input, null, 2) ?? "";
  const lines = text.split("\n");
  const big = lines.length > TOOL_INPUT_LINES || text.length > TOOL_INPUT_CHARS;
  const shown = big && !all ? lines.slice(0, TOOL_INPUT_LINES).join("\n").slice(0, TOOL_INPUT_CHARS) + "\n…" : text;
  return (
    <div className="flex flex-col gap-1">
      <pre className="whitespace-pre-wrap rounded-md bg-subtle px-2 py-1.5 font-mono text-xs [overflow-wrap:anywhere]">{shown}</pre>
      {big ? (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setAll((a) => !a)}>
          {all ? "Show less" : "Show all"}
        </Button>
      ) : null}
    </div>
  );
}

/** What exactly is being asked for, per kind. The plan is left out when `hidePlan` is set. */
export function RequestBody({ request, hidePlan }: { request: ApprovalRequest; hidePlan?: boolean }) {
  switch (request.type) {
    case "command":
      return (
        <div className="flex flex-col gap-1.5">
          <pre className="whitespace-pre-wrap rounded-md bg-subtle px-2.5 py-2 font-mono text-[13px] [overflow-wrap:anywhere]">
            {request.command}
          </pre>
          {request.cwd ? (
            <p className="text-xs text-fg-subtle [overflow-wrap:anywhere]">
              In <span className="font-mono">{request.cwd}</span>
            </p>
          ) : null}
          <Reason text={request.reason} />
        </div>
      );
    case "file_change":
      return (
        <div className="flex flex-col gap-2">
          <Reason text={request.reason} />
          <FileChanges changes={request.changes} />
        </div>
      );
    case "tool":
      return (
        <div className="flex flex-col gap-1.5">
          <p className="text-sm">
            <span className="font-mono font-medium">{request.name}</span>
            {request.server ? <span className="text-fg-subtle"> from {request.server}</span> : null}
          </p>
          <ToolInput input={request.input} />
          <Reason text={request.reason} />
        </div>
      );
    case "plan":
      return hidePlan ? null : (
        <div className="max-h-80 overflow-auto rounded-md border border-border-subtle px-3 py-2">
          <Markdown>{request.markdown}</Markdown>
        </div>
      );
  }
}
