import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { href } from "@/app/router";
import { SegmentedControl } from "@/components/ui";
import { addUp, useProjectUsage, usedText, type Used } from "@/features/team/projectUsage";
import { cn } from "@/lib/cn";
import type { ConversationUsage, ProviderInfo, UsedFor } from "@/protocol";

const KINDS: { kind: UsedFor; label: string }[] = [
  { kind: "chat", label: "Orchestrator and your chats" },
  { kind: "helper", label: "Helpers" },
  { kind: "review", label: "Reviews" },
];
const DEAREST_SHOWN = 5;
const WEEK = 7 * 24 * 60 * 60 * 1000;

function Line({ label, used, link }: { label: string; used: Used; link?: string }) {
  return (
    <li className="flex items-baseline gap-3 text-xs">
      {link ? (
        <a href={link} className="min-w-0 flex-1 truncate rounded-xs text-fg-muted hover:text-fg focus-ring">
          {label}
        </a>
      ) : (
        <span className="min-w-0 flex-1 truncate text-fg-muted">{label}</span>
      )}
      <span className="shrink-0 tabular-nums text-fg">{usedText(used) ?? "No figures"}</span>
    </li>
  );
}

function byModel(all: ConversationUsage[], providers: readonly ProviderInfo[]): [string, Used][] {
  const groups = new Map<string, ConversationUsage[]>();
  for (const c of all) {
    const p = providers.find((x) => x.id === c.provider_id);
    const model = p?.models.find((m) => m.id === c.model)?.name ?? c.model ?? "default model";
    const key = `${p?.name ?? c.provider_id} · ${model}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups].map(([k, list]): [string, Used] => [k, addUp(list)]).sort((a, b) => b[1].cost - a[1].cost);
}

/** What the project used, by who used it: closed until it is asked for. */
export function UsageSection({ projectId, providers }: { projectId: string; providers: readonly ProviderInfo[] }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Usage" className="rounded-lg border border-border bg-surface">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-fg hover:bg-surface-hover focus-ring">
        <ChevronRight aria-hidden className={cn("size-3.5 text-fg-subtle transition-transform", open && "rotate-90")} />
        What this project used
      </button>
      {open ? <Figures projectId={projectId} providers={providers} /> : null}
    </section>
  );
}

function Figures({ projectId, providers }: { projectId: string; providers: readonly ProviderInfo[] }) {
  const [span, setSpan] = useState<"week" | "all">("week");
  // Fixed while it is open, so that the same question is not asked anew with every draw.
  const [weekAgo] = useState(() => Date.now() - WEEK);
  const used = useProjectUsage(projectId, span === "week" ? weekAgo : null);
  return (
    <div className="flex flex-col gap-3 border-t border-border px-3 py-2.5">
      <SegmentedControl
        aria-label="Which stretch of time"
        value={span}
        onChange={setSpan}
        segments={[
          { value: "week", label: "Last 7 days" },
          { value: "all", label: "All of it" },
        ]}
      />
      {used === null ? <p className="text-xs text-fg-subtle">Adding it up…</p> : used.length === 0 ? <p className="text-xs text-fg-subtle">Nothing was used in this time.</p> : null}
      {used?.length ? (
        <>
          <ul aria-label="By who used it" className="flex flex-col gap-1">
            {KINDS.map(({ kind, label }) => {
              const of = used.filter((c) => c.used_for === kind);
              return of.length ? <Line key={kind} label={label} used={addUp(of)} /> : null;
            })}
            <li className="flex items-baseline gap-3 border-t border-border pt-1 text-xs font-medium text-fg">
              <span className="flex-1">Together</span>
              <span className="tabular-nums">{usedText(addUp(used)) ?? "No figures"}</span>
            </li>
          </ul>
          <div>
            <h4 className="mb-1 text-xs text-fg-subtle">By model</h4>
            <ul aria-label="By model" className="flex flex-col gap-1">
              {byModel(used, providers).map(([label, u]) => (
                <Line key={label} label={label} used={u} />
              ))}
            </ul>
          </div>
          <div>
            <h4 className="mb-1 text-xs text-fg-subtle">Used most</h4>
            <ul aria-label="Used most" className="flex flex-col gap-1">
              {used.slice(0, DEAREST_SHOWN).map((c) => (
                <Line key={c.thread_id} label={c.title || "Untitled"} used={addUp([c])} link={href({ name: "thread", threadId: c.thread_id })} />
              ))}
            </ul>
          </div>
          <p className="text-xs text-fg-subtle">
            In dollars, as the agents reckon it at pay-as-you-go prices. Your subscription is not charged this: use it to compare. An agent that gives no price shows its tokens, or no figures.
          </p>
        </>
      ) : null}
    </div>
  );
}
