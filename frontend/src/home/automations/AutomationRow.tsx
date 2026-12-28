import { AlarmClock, AudioLines, Loader2, Play, Workflow, Zap } from "lucide-react";
import type { ReactNode } from "react";

import type { HomeAutomation } from "@/api/homeAutomations";
import { cn } from "@/utils/cn";

import { runWords } from "./steps";

/** One automation, wherever it's listed: what sets it off (its phrase first), how it last went, and running it, a tap away. */

/** "“Movie time”", "At 6:30 pm", "Switched off": what sets it off, in a line. */
export function askWords(a: HomeAutomation): string {
  if (a.steps === 0) return "No steps yet";
  if (!a.enabled) return "Switched off";
  const other = a.trigger.kind !== "asked" ? a.trigger.words : "";
  if (a.phrases.length > 0) return `Say “${a.phrases[0]}”${other ? `, or ${other.charAt(0).toLowerCase()}${other.slice(1)}` : ""}`;
  return other || "Tap to run it";
}

export function AutomationRow({ a, busy, onRun, onOpen, children }: { a: HomeAutomation; busy: boolean; onRun: (el: Element) => void; /** Change it. */ onOpen?: () => void; children?: ReactNode }) {
  const last = runWords(a.last);
  const Icon = a.phrases.length > 0 ? AudioLines : a.trigger.kind === "schedule" ? AlarmClock : a.trigger.kind === "device" ? Zap : Workflow;
  const words = (
    <>
      <span className="nm hm-cut">{a.name}</span>
      <span className="st hm-cut">{askWords(a)}</span>
      {(last.tone === "bad" || last.tone === "warn") && <span className={cn("st hm-cut", last.tone === "bad" ? "!text-[var(--danger)]" : "!text-[var(--warning-text)]")}>{last.words}</span>}
    </>
  );
  return (
    <div className="hm-li">
      <span className={cn("hm-ic", !a.enabled && "opacity-60")}><Icon width={18} height={18} aria-hidden /></span>
      {onOpen ? <button type="button" className="hm-grow min-h-11 rounded-lg text-left" aria-label={`${a.can_edit ? "Change" : "Look at"} ${a.name}`} onClick={onOpen}>{words}</button> : <div className="hm-grow">{words}</div>}
      <button type="button" className="hm-rb" aria-label={`Run ${a.name}`} title={a.steps === 0 ? "It has no steps yet" : `Run ${a.name}`} disabled={a.steps === 0 || busy} onClick={(e) => onRun(e.currentTarget)}>
        {busy ? <Loader2 className="h-[18px] w-[18px] animate-spin" aria-hidden /> : <Play className="h-[18px] w-[18px]" aria-hidden />}
      </button>
      {children}
    </div>
  );
}
