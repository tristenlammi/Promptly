import { useMemo, useState } from "react";

import type { CrewInfo, CrewMember, CrewModel, Role } from "@/api/projects";
import { Button } from "@/components/shared/Button";
import { cn } from "@/utils/cn";

import { canBe, GoodAt, ROLE_ORDER } from "./crew";
import { AddNode, MapNode, MapTree, RemoveNode, type MapMember } from "./crewPanel";
import { crewProblem, goodAtIdea, memberKey, ROLE_WORDS, roleName, shortModel } from "./crewWords";
import { dollarsToMicros, money } from "./words";

/**
 * The crew as a map you build: the orchestrator on top, the members under it,
 * and under a builder the members that report to it (at most three levels).
 * "+" adds a member under a node; a node opens to change its model, its job,
 * what it is good at and the owner's own instructions for it. It saves the
 * same list the simple form does, checked by the server the same way.
 */

const muted = "text-[var(--text-muted)]";
const field =
  "h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-[16px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none md:text-sm";

export const MAX_MEMBERS = 16;
export const MAX_DEPTH = 3;
export const PROMPT_MAX = 2000;
const JOBS: Role[] = ["builder", "scout", "reviewer", "adviser"];

export interface Node extends CrewMember {
  key: string;
  parent: string | null;
}

let made = 0;
const newKey = () => `n${Date.now().toString(36)}${(made++).toString(36)}`;

/** The members as nodes of a tree: each with a key, and the key of the one it reports to. */
export function nodesFrom(members: CrewMember[]): Node[] {
  return members.map((m) => ({ ...m, key: m.key ?? newKey(), parent: m.parent ?? null }));
}

/** How far below the orchestrator a node is (1: it reports to the orchestrator). */
export function depthOf(nodes: Node[], key: string): number {
  let n = 0;
  let at = nodes.find((x) => x.key === key);
  const seen = new Set<string>();
  while (at && !seen.has(at.key)) {
    seen.add(at.key);
    n += 1;
    at = at.parent ? nodes.find((x) => x.key === at!.parent) : undefined;
  }
  return n;
}

/** Whether a node may have members under it: a builder, not a fallback, above the deepest level. */
export function mayHaveReports(nodes: Node[], node: Node | null): boolean {
  if (!node) return true; // the orchestrator
  return node.role === "builder" && !node.fallback && depthOf(nodes, node.key) < MAX_DEPTH;
}

/** Everything under a node, all the way down. */
export function below(nodes: Node[], key: string): Node[] {
  const out: Node[] = [];
  const walk = (k: string) => {
    for (const n of nodes.filter((x) => x.parent === k)) {
      out.push(n);
      walk(n.key);
    }
  };
  walk(key);
  return out;
}

/** What is wrong with the tree as drawn, in plain words (the server says the same). null: it can be saved. */
export function treeProblem(nodes: Node[]): string | null {
  const flat = crewProblem(nodes);
  if (flat) return flat;
  if (nodes.length > MAX_MEMBERS) return `A crew can have at most ${MAX_MEMBERS} members. Take some out first.`;
  for (const n of nodes) {
    if (!n.parent) continue;
    const head = nodes.find((x) => x.key === n.parent);
    if (!head) return "A member reports to someone who isn't in the crew. Choose who it reports to again.";
    if (head.role !== "builder") return "Only a builder can have members reporting to it.";
    if (depthOf(nodes, n.key) > MAX_DEPTH) return `The crew can be at most ${MAX_DEPTH} levels deep under the orchestrator.`;
  }
  return null;
}

/** Remove a node. Its reports go up to its own head ("up") or go with it ("all"). */
export function removeNode(nodes: Node[], key: string, reports: "up" | "all"): Node[] {
  const gone = nodes.find((n) => n.key === key);
  if (!gone) return nodes;
  if (reports === "all") {
    const drop = new Set([key, ...below(nodes, key).map((n) => n.key)]);
    return nodes.filter((n) => !drop.has(n.key));
  }
  return nodes.filter((n) => n.key !== key).map((n) => (n.parent === key ? { ...n, parent: gone.parent } : n));
}

/** Who a node could report to: the orchestrator, or a builder that may have reports and isn't the node or under it. */
export function headsFor(nodes: Node[], node: Node): (Node | null)[] {
  const mine = new Set([node.key, ...below(nodes, node.key).map((n) => n.key)]);
  const depthBelow = Math.max(0, ...below(nodes, node.key).map((n) => depthOf(nodes, n.key) - depthOf(nodes, node.key)));
  return [null, ...nodes.filter((h) => !mine.has(h.key) && h.role === "builder" && !h.fallback && depthOf(nodes, h.key) + 1 + depthBelow <= MAX_DEPTH)];
}

export function CrewBuilder({
  info,
  busy,
  error,
  onSave,
  onCancel,
  saveLabel,
}: {
  info: CrewInfo;
  busy: boolean;
  error: string | null;
  onSave: (members: CrewMember[]) => void;
  onCancel: () => void;
  /** What the save button says, when it isn't the usual. */
  saveLabel?: string;
}) {
  const [nodes, setNodes] = useState<Node[]>(() => nodesFrom(info.has_crew ? info.members : info.suggestion));
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | "lead" | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const problem = treeProblem(nodes);
  const usable = info.models.filter((m) => m.roles.builder.ok || m.roles.adviser.ok);
  const model = (n: Pick<CrewMember, "provider_id" | "model_id">) => info.models.find((m) => memberKey(m) === memberKey(n));
  const nameOf = (n: Pick<CrewMember, "provider_id" | "model_id">) => model(n)?.name ?? shortModel(n.model_id);
  const lead = nodes.find((n) => n.role === "orchestrator" && !n.fallback) ?? null;
  const put = (key: string, patch: Partial<Node>) => setNodes((all) => all.map((n) => (n.key === key ? { ...n, ...patch } : n)));
  const asMap = (n: Node): MapMember => ({ key: n.key, parent: n.parent, role: n.role, fallback: n.fallback, modelId: n.model_id, name: nameOf(n), goodAt: n.good_at || undefined });

  const add = (parent: string | null, m: CrewModel, role: Role) => {
    const node: Node = { key: newKey(), parent, role, fallback: false, provider_id: m.provider_id, model_id: m.model_id, note: "", good_at: "", prompt: "" };
    setNodes((all) => [...all, node]);
    setAdding(null);
    setEditing(node.key);
  };

  const subtree = (n: Node): React.ReactNode => {
    const kids = nodes.filter((x) => x.parent === n.key && !x.fallback);
    const node = (
      <MapNode
        member={asMap(n)}
        testId="build-node"
        selected={editing === n.key}
        sub={n.prompt ? "Has your instructions" : n.budget_micros ? `Up to ${money(n.budget_micros)}` : undefined}
        onClick={() => setEditing(editing === n.key ? null : n.key)}
        actions={<RemoveNode onClick={() => (below(nodes, n.key).length ? setRemoving(n.key) : setNodes((all) => removeNode(all, n.key, "up")))} label={`Remove ${nameOf(n)}`} />}
      />
    );
    if (!kids.length && !mayHaveReports(nodes, n)) return <div key={n.key}>{node}</div>;
    return (
      <div key={n.key} className="flex min-w-0 flex-col items-center">
        <MapTree lead={node} label={`Reporting to ${nameOf(n)}`} testId="build-branch">
          {kids.map(subtree)}
          {mayHaveReports(nodes, n) && nodes.length < MAX_MEMBERS && <AddNode onClick={() => setAdding(n.key)} label="Add a report" />}
        </MapTree>
      </div>
    );
  };

  const top = nodes.filter((n) => !n.parent && n.role !== "orchestrator" && !n.fallback);
  const edited = nodes.find((n) => n.key === editing) ?? null;
  const fallbacks = nodes.filter((n) => n.fallback);
  const usedRoles = ROLE_ORDER.filter((r) => nodes.some((n) => n.role === r && !n.fallback));
  return (
    <div data-testid="crew-builder" className="flex flex-col gap-4">
      <p className={cn("text-sm", muted)}>
        The orchestrator leads. Add members under it, and under a builder the members that report to it (up to {MAX_DEPTH} levels). Click a member to change it.
      </p>
      <div className="min-w-0 rounded-card border border-[var(--border)] p-3">
        {lead ? (
          <MapTree
            lead={<MapNode member={asMap(lead)} lead testId="build-node" selected={editing === lead.key} sub={lead.prompt ? "Has your instructions" : "Plans and hands out the work"} onClick={() => setEditing(editing === lead.key ? null : lead.key)} />}
            label="The crew"
            testId="crew-map-builder"
          >
            {top.map(subtree)}
            {nodes.length < MAX_MEMBERS && <AddNode onClick={() => setAdding("lead")} />}
          </MapTree>
        ) : (
          <div className="flex justify-center">
            <AddNode onClick={() => setAdding("lead-new")} label="Choose the orchestrator" />
          </div>
        )}
      </div>

      {adding !== null && (
        <AddForm
          models={usable}
          lead={adding === "lead-new"}
          onAdd={(m, role) => (adding === "lead-new" ? add(null, m, "orchestrator") : add(adding === "lead" ? null : adding, m, role))}
          onCancel={() => setAdding(null)}
        />
      )}

      {removing && (
        <div role="alertdialog" aria-label="Remove a member who has reports" data-testid="remove-head" className="flex flex-col gap-2 rounded-card border border-[var(--warning-border)] bg-[var(--warning-bg)] p-3">
          <p className="text-sm text-[var(--text)]">
            {below(nodes, removing).length} member{below(nodes, removing).length === 1 ? " reports" : "s report"} to {nameOf(nodes.find((n) => n.key === removing)!)}. What should happen to them?
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => (setNodes((all) => removeNode(all, removing, "up")), setRemoving(null))}>
              Move them up a level
            </Button>
            <Button size="sm" onClick={() => (setNodes((all) => removeNode(all, removing, "all")), setRemoving(null))}>
              Remove them too
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>
              Keep everything
            </Button>
          </div>
        </div>
      )}

      {edited && (
        <section data-testid="node-editor" aria-label={`Change ${nameOf(edited)}`} className="flex flex-col gap-3 rounded-card border border-[var(--border)] p-3">
          <p className="text-sm font-medium text-[var(--text)]">{edited.role === "orchestrator" ? "The orchestrator" : nameOf(edited)}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="node-model" className="mb-1 block text-xs font-medium text-[var(--text)]">
                Model
              </label>
              <select id="node-model" value={memberKey(edited)} onChange={(e) => {
                const m = info.models.find((x) => memberKey(x) === e.target.value);
                if (m) put(edited.key, { provider_id: m.provider_id, model_id: m.model_id });
              }} className={field}>
                {usable.filter((m) => canBe(m, edited.role).ok).map((m) => (
                  <option key={memberKey(m)} value={memberKey(m)}>
                    {m.name} ({m.provider_name})
                  </option>
                ))}
              </select>
            </div>
            {edited.role !== "orchestrator" && (
              <div>
                <label htmlFor="node-role" className="mb-1 block text-xs font-medium text-[var(--text)]">
                  Its job
                </label>
                <select id="node-role" value={edited.role} onChange={(e) => {
                  const role = e.target.value as Role;
                  // A member that isn't a builder can't keep reports: they move up to its own head.
                  setNodes((all) => all.map((n) => (n.key === edited.key ? { ...n, role } : role !== "builder" && n.parent === edited.key ? { ...n, parent: edited.parent } : n)));
                }} className={field}>
                  {JOBS.map((r) => (
                    <option key={r} value={r} disabled={!canBe(model(edited) ?? usable[0], r).ok}>
                      {ROLE_WORDS[r].name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {edited.role !== "orchestrator" && (
              <div>
                <label htmlFor="node-parent" className="mb-1 block text-xs font-medium text-[var(--text)]">
                  Reports to
                </label>
                <select id="node-parent" value={edited.parent ?? ""} onChange={(e) => put(edited.key, { parent: e.target.value || null })} className={field}>
                  {headsFor(nodes, edited).map((h) => (
                    <option key={h?.key ?? "lead"} value={h?.key ?? ""}>
                      {h ? `${nameOf(h)} (builder)` : "The orchestrator"}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {edited.role !== "orchestrator" && below(nodes, edited.key).length > 0 && (
              <div>
                <label htmlFor="node-cap" className="mb-1 block text-xs font-medium text-[var(--text)]">
                  Most its branch may spend (optional, US dollars)
                </label>
                <input
                  id="node-cap"
                  inputMode="decimal"
                  defaultValue={edited.budget_micros ? (edited.budget_micros / 1_000_000).toFixed(2) : ""}
                  onBlur={(e) => put(edited.key, { budget_micros: e.target.value.trim() ? dollarsToMicros(e.target.value) : null })}
                  placeholder="No cap of its own"
                  className={field}
                />
              </div>
            )}
          </div>
          {edited.role !== "orchestrator" && <GoodAt id={edited.key} idea={goodAtIdea(edited.model_id, nameOf(edited))} value={edited.good_at ?? ""} onChange={(v) => put(edited.key, { good_at: v })} />}
          <div>
            <label htmlFor="node-prompt" className="mb-1 block text-xs font-medium text-[var(--text)]">
              Your instructions for it <span className={cn("font-normal", muted)}>(added to what Promptly tells it; they can't change its tools, budget or rules)</span>
            </label>
            <textarea
              id="node-prompt"
              value={edited.prompt ?? ""}
              maxLength={PROMPT_MAX}
              rows={3}
              onChange={(e) => put(edited.key, { prompt: e.target.value })}
              placeholder="For example: keep each change small, and explain why in one line."
              className={cn(field, "h-auto py-2")}
            />
          </div>
          <div>
            <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
              Done
            </Button>
          </div>
        </section>
      )}

      {usedRoles.length > 0 && (
        <div className="flex flex-col gap-2 rounded-card border border-[var(--border)] p-3" data-testid="build-fallbacks">
          <p className="text-sm font-medium text-[var(--text)]">If a model can't go on</p>
          <p className={cn("text-xs", muted)}>Its job goes to the model you choose here, with a note of the work so far. Optional.</p>
          {usedRoles.map((role) => {
            const now = fallbacks.find((f) => f.role === role);
            return (
              <div key={role}>
                <label htmlFor={`build-fallback-${role}`} className="mb-1 block text-xs font-medium text-[var(--text)]">
                  Fallback for the {roleName(role).toLowerCase()}
                </label>
                <select
                  id={`build-fallback-${role}`}
                  value={now ? memberKey(now) : ""}
                  onChange={(e) => {
                    const m = info.models.find((x) => memberKey(x) === e.target.value);
                    setNodes((all) => [
                      ...all.filter((n) => !(n.fallback && n.role === role)),
                      ...(m ? [{ key: newKey(), parent: null, role, fallback: true, provider_id: m.provider_id, model_id: m.model_id, note: "", good_at: "", prompt: "" } as Node] : []),
                    ]);
                  }}
                  className={field}
                >
                  <option value="">None</option>
                  {info.models.filter((m) => canBe(m, role).ok).map((m) => (
                    <option key={memberKey(m)} value={memberKey(m)}>
                      {m.name} ({m.provider_name})
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      )}

      {(problem || error) && (
        <p role="alert" data-testid="crew-problem" className="text-sm text-[var(--danger)]">
          {error ?? problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" className="!bg-[#D97757] !text-white" onClick={() => onSave(nodes)} disabled={!!problem || nodes.length === 0} loading={busy} data-testid="crew-save">
          {saveLabel ?? (info.has_crew ? "Save the crew" : "Use this crew")}
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** Adding a member: which model (from those this person may use), and its job. */
function AddForm({ models, lead, onAdd, onCancel }: { models: CrewModel[]; lead: boolean; onAdd: (m: CrewModel, role: Role) => void; onCancel: () => void }) {
  const [key, setKey] = useState(() => (models[0] ? memberKey(models[0]) : ""));
  const m = useMemo(() => models.find((x) => memberKey(x) === key) ?? null, [models, key]);
  const [role, setRole] = useState<Role>(lead ? "orchestrator" : "builder");
  const ok = !!m && canBe(m, role).ok;
  return (
    <section data-testid="add-member" aria-label="Add a member" className="flex flex-col gap-3 rounded-card border border-[#D97757]/50 p-3">
      <p className="text-sm font-medium text-[var(--text)]">{lead ? "Choose the orchestrator" : "Add a member"}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="add-model" className="mb-1 block text-xs font-medium text-[var(--text)]">
            Model
          </label>
          <select id="add-model" value={key} onChange={(e) => setKey(e.target.value)} className={field}>
            {models.map((x) => (
              <option key={memberKey(x)} value={memberKey(x)}>
                {x.name} ({x.provider_name})
              </option>
            ))}
          </select>
        </div>
        {!lead && (
          <div>
            <label htmlFor="add-role" className="mb-1 block text-xs font-medium text-[var(--text)]">
              Its job
            </label>
            <select id="add-role" value={role} onChange={(e) => setRole(e.target.value as Role)} className={field}>
              {JOBS.map((r) => (
                <option key={r} value={r}>
                  {ROLE_WORDS[r].name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <p className={cn("text-xs", muted)}>{ROLE_WORDS[role].does}</p>
      {m && !ok && <p className="text-xs text-[var(--danger)]">{canBe(m, role).why}</p>}
      <div className="flex gap-2">
        <Button size="sm" variant="primary" className="!bg-[#D97757] !text-white" disabled={!ok} onClick={() => m && onAdd(m, role)} data-testid="add-confirm">
          Add
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </section>
  );
}
