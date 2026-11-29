import { Network } from "lucide-react";
import { createContext, useContext } from "react";

import type { Ask, CrewMember, ProposedMember } from "@/api/projects";
import { cn } from "@/utils/cn";

import { modelColour, plainModel, roleName, shortModel } from "./crewWords";

/**
 * A team the orchestrator proposed, on its decision card: the proposed crew
 * as a tree, a rough word for what it costs to run, and the way into the
 * crew map to change it. Nothing here saves anything: "Use this team" is
 * the owner's answer (the server saves the crew then, checked like any
 * save), "Change it" opens the map with the proposal in it, and "Keep it
 * simple" leaves the project as it is.
 */

const muted = "text-[var(--text-muted)]";

/** What the page offers a proposal's card: opening the crew map with the proposed team in it. */
export const ProposalContext = createContext<{ change?: (ask: Ask) => void }>({});

/** The proposed members as the crew setup takes them. */
export function proposedMembers(ask: Ask): CrewMember[] {
  return (ask.proposal?.members ?? []).map((m) => ({
    key: m.key,
    parent: m.parent ?? null,
    role: m.role,
    fallback: false,
    provider_id: m.provider_id,
    model_id: m.model_id,
    // The member's own name. (A team proposed before members had names kept the model's name there: it is given one instead.)
    name: m.model_name ? (m.name ?? "") : "",
    note: "",
    good_at: m.good_at ?? "",
    prompt: m.prompt ?? "",
  }));
}

const TIER: Record<string, string> = { low: "Low cost", medium: "Medium cost", high: "High cost", unknown: "Cost not known" };

function Member({ m, all, level }: { m: ProposedMember; all: ProposedMember[]; level: number }) {
  const kids = all.filter((x) => x.parent === m.key);
  return (
    <li>
      <div data-testid="proposed-member" data-role={m.role} className="flex min-w-0 items-start gap-2 py-1" style={{ paddingLeft: level * 16 }}>
        <span aria-hidden className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: modelColour(m.model_id) }} />
        <span className="min-w-0">
          <span className="block break-words text-sm text-[var(--text)]">
            <span className="font-medium">{m.name || shortModel(m.model_id)}</span>{" "}
            <span className={muted}>
              · {m.role === "orchestrator" ? "Leads the crew" : roleName(m.role)}
              {m.model_name ? ` · ${plainModel(m.model_name)}` : ""}
            </span>
            {m.good_at ? <span className={muted}> · use it for {m.good_at}</span> : null}
          </span>
          {m.prompt ? (
            <span className={cn("block break-words text-xs", muted)} data-testid="proposed-instructions">
              Its instructions: {m.prompt.length > 220 ? `${m.prompt.slice(0, 220)}…` : m.prompt}
            </span>
          ) : null}
        </span>
      </div>
      {kids.length > 0 && (
        <ul>
          {kids.map((k) => (
            <Member key={k.key} m={k} all={all} level={level + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function ProposedTeam({ ask }: { ask: Ask }) {
  const { change } = useContext(ProposalContext);
  const members = ask.proposal?.members ?? [];
  if (!members.length) return null;
  const keys = new Set(members.map((m) => m.key));
  const lead = members.find((m) => m.role === "orchestrator");
  const top = members.filter((m) => m !== lead && !(m.parent && keys.has(m.parent)));
  const tier = ask.proposal?.tier;
  return (
    <div data-testid="proposed-team" className="flex flex-col gap-2 rounded-card border border-[var(--border)] p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="text-sm font-medium text-[var(--text)]">
          The proposed team · {members.length} member{members.length === 1 ? "" : "s"}
        </p>
        {tier && (
          <span data-testid="proposed-tier" title={tier.words} className="rounded-full border border-[var(--border)] px-2 py-0.5 text-xs text-[var(--text)]">
            {TIER[tier.name] ?? "Cost not known"}
          </span>
        )}
        {change && ask.status === "open" && (
          <button type="button" data-testid="proposed-open-map" onClick={() => change(ask)} className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-[#D97757] hover:underline">
            <Network className="h-3.5 w-3.5" aria-hidden /> Open in the crew map
          </button>
        )}
      </div>
      <ul aria-label="The proposed team">
        {lead && <Member m={lead} all={[]} level={0} />}
        {top.map((m) => (
          <Member key={m.key} m={m} all={members} level={lead ? 1 : 0} />
        ))}
      </ul>
      <p className={cn("text-xs", muted)}>
        {tier?.words ? `${tier.words} ` : ""}Each member is one agent that does one job at a time. Only models you may use are in it. Nothing is saved and no work starts until you answer.
      </p>
    </div>
  );
}
