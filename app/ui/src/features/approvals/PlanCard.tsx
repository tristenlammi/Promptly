import { writeClipboard } from "@/lib/clipboard";
import { Check, ClipboardList, Copy } from "lucide-react";
import { useState } from "react";
import { Button, Markdown, Spinner, toast } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { Item } from "@/protocol";
import { useOpenRequests } from "./openRequests";

const LONG_CHARS = 1800;
const LONG_LINES = 28;

/** The plan the agent wrote in plan mode, to read. Its approval is a separate item. */
export function PlanCard({ item }: { item: Item }) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  // Once the agent asks to start building, the plan is written: it is the person's answer
  // that is awaited, not more of the plan.
  const asked = useOpenRequests(item.thread_id).some((r) => r.kind.type === "approval" && r.kind.request.type === "plan");
  if (item.kind.type !== "plan") return null;
  const md = item.kind.markdown;
  const streaming = item.status === "in_progress" && !asked;
  const long = md.length > LONG_CHARS || md.split("\n").length > LONG_LINES;
  const collapsed = long && !expanded && !streaming;

  const copy = async () => {
    try {
      await writeClipboard(md);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Couldn't copy the plan", { description: "Your system did not allow access to the clipboard." });
    }
  };

  return (
    <section aria-label="Plan" className="rounded-lg border border-border bg-surface">
      <header className="flex items-center gap-2 border-b border-border-subtle px-3 py-1.5 text-xs text-fg-muted">
        <ClipboardList className="size-3.5" />
        <span className="font-medium text-fg">Plan</span>
        {streaming ? (
          <span className="flex items-center gap-1 text-fg-subtle">
            <Spinner size="sm" /> Writing
          </span>
        ) : null}
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => void copy()} aria-label="Copy the plan" icon={copied ? <Check /> : <Copy />}>
          {copied ? "Copied" : "Copy"}
        </Button>
      </header>
      <div className="relative">
        <div className={cn("mx-auto max-w-[72ch] px-4 py-3", collapsed && "max-h-72 overflow-hidden")}>
          <Markdown>{md}</Markdown>
        </div>
        {collapsed ? <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 rounded-b-lg bg-gradient-to-t from-surface to-transparent" /> : null}
      </div>
      {long && !streaming ? (
        <div className="border-t border-border-subtle px-3 py-1">
          <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded((e) => !e)}>
            {expanded ? "Show less" : "Show the whole plan"}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
