import { Copy, Globe, Plug, Wrench } from "lucide-react";
import type { ReactNode } from "react";
import { IconButton } from "@/components/ui";
import { browserStep } from "@/features/browser/chat/steps";
import type { Item } from "@/protocol";
import { copyText } from "../model/actions";
import { stripAnsi } from "../model/ansi";
import { defaultExpanded, useExpanded } from "../model/collapse";
import { isEmptyInput, ownToolLabel, prettyJson, toolName } from "../model/describe";
import { Inset, RowShell } from "../parts/RowShell";
import { TerminalOutput } from "../parts/TerminalOutput";

type Kind = Extract<Item["kind"], { type: "tool" }>;

/** How the team's merge tool ended, from what it answered. */
export function mergeTitle(output: string, running: boolean): string {
  if (running) return "Bringing a helper's work in";
  if (output.startsWith("[conflicts]")) {
    const n = output.split("\n").filter((l) => l.startsWith("- ")).length;
    return `Merge stopped: ${n} file${n === 1 ? "" : "s"} changed on both sides`;
  }
  if (output.startsWith("Merged the branch")) return "Brought a helper's work in";
  if (output.startsWith("Nothing to merge")) return "Nothing to bring in from the helper";
  if (output.startsWith("The merge was given up")) return "Gave up the merge";
  return "Could not bring the helper's work in";
}

/** Any other tool, MCP tools included: its title (or name), and input and output on expand. */
export function Tool({ item }: { item: Item }) {
  const k = item.kind as Kind;
  const [open, toggle] = useExpanded(item.id, defaultExpanded(item));
  // Waiting for a helper that takes long: the helper's own card shows its work.
  if (k.server === "team" && k.name === "wait") {
    return (
      <RowShell
        icon={<Plug />}
        title={<span>{item.status === "in_progress" ? "Waiting for the helper" : "Waited for the helper"}</span>}
        label="Waited for the helper"
        status={item.status}
        open={false}
      />
    );
  }
  const input = isEmptyInput(k.input) ? null : prettyJson(k.input);
  const output = k.output ? prettyJson(k.output) : null;
  // Bringing a helper's branch in: say how it ended, in words.
  const merge = k.server === "team" && k.name === "merge" ? mergeTitle(k.output ?? "", item.status === "in_progress") : null;
  const step = browserStep(k, item.status === "in_progress");
  const own = step ?? (merge ? null : ownToolLabel(k, item.status));
  const conflicts = (k.output ?? "").startsWith("[conflicts]");
  return (
    <RowShell
      icon={step ? <Globe /> : k.server ? <Plug /> : <Wrench />}
      title={
        <>
          <span className={item.status === "in_progress" ? undefined : "text-fg"}>{merge ?? own ?? k.title ?? k.name}</span>
          {merge && conflicts ? <span className="ml-2 text-[11px] text-warning-text">the agent has to settle them</span> : null}
          {k.title && !own ? <span className="ml-2 font-mono text-[11px] text-fg-subtle">{toolName(k)}</span> : null}
          {!k.title && k.server && !own ? <span className="ml-2 font-mono text-[11px] text-fg-subtle">{k.server}</span> : null}
        </>
      }
      label={step ?? `Tool ${toolName(k)}${k.title ? `: ${k.title}` : ""}`}
      status={item.status}
      open={open}
      onToggle={input || output || item.status === "in_progress" ? toggle : undefined}
      actions={
        <>
          {input ? <IconButton size="xs" label="Copy input" icon={<Copy />} onClick={() => void copyText(input, "Input copied")} /> : null}
          {output ? <IconButton size="xs" label="Copy output" icon={<Copy />} onClick={() => void copyText(stripAnsi(output), "Output copied")} /> : null}
        </>
      }
    >
      <Inset>
        {input ? (
          <Section label="Input">
            <pre className="max-h-60 overflow-auto px-3 pb-2 font-mono text-xs leading-[1.55] whitespace-pre-wrap break-words text-fg">{input}</pre>
          </Section>
        ) : null}
        <Section label="Output" divided={!!input}>
          {output ? (
            <TerminalOutput text={output} streaming={item.status === "in_progress"} maxHeight={280} className="pt-0" />
          ) : (
            <div className="px-3 pb-2 text-xs text-fg-subtle italic">{item.status === "in_progress" ? "Waiting for output…" : "No output"}</div>
          )}
        </Section>
      </Inset>
    </RowShell>
  );
}

function Section({ label, divided, children }: { label: string; divided?: boolean; children: ReactNode }) {
  return (
    <div className={divided ? "border-t border-border-subtle" : undefined}>
      <div className="px-3 pt-1.5 pb-1 text-2xs font-medium tracking-wide text-fg-subtle uppercase">{label}</div>
      {children}
    </div>
  );
}
