import { Plus, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";

import type { CrewInfo, CrewMember, Role } from "@/api/projects";
import { Button } from "@/components/shared/Button";
import { cn } from "@/utils/cn";

import { canBe, GoodAt, ROLE_ORDER } from "./crew";
import { AddUnder, MapCanvas, MapNode, MapTree, type MapMember } from "./crewPanel";
import { crewProblem, fillNames, goodAtIdea, isMadeUpName, memberKey, NAME_MAX, nextName, plainModel, ROLE_WORDS, roleName, shortModel } from "./crewWords";
import { dollarsToMicros } from "./words";

/**
 * The crew as a map you build: the orchestrator on top, the members under it,
 * and under a builder the members that report to it (at most three levels).
 *
 * One way to do each thing, the same at every level: "+ Add" in the row
 * under a member adds a member who reports to it, in that place (the orchestrator and
 * builders have one; nobody else can lead); clicking a member opens it beside
 * the map, to change its name, its model, its job, what to use it for and the
 * owner's own instructions, or to remove it. Each node is one member: one
 * named agent that does one job at a time (the same model can be several).
 * It saves the same list the simple form does, checked by the server the
 * same way.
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
  /** The member's own name: every node has one. */
  name: string;
}

let made = 0;
const newKey = () => `n${Date.now().toString(36)}${(made++).toString(36)}`;

/** The members as nodes of a tree: each with a key, and the key of the one it reports to. */
export function nodesFrom(members: CrewMember[]): Node[] {
  return fillNames(members).map((m) => ({ ...m, name: m.name ?? "", key: m.key ?? newKey(), parent: m.parent ?? null }));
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
  onChange,
}: {
  /** Told what is on the map now (and what is wrong with it, if anything), each time it changes. */
  onChange?: (members: CrewMember[], problem: string | null) => void;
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
  const [removing, setRemoving] = useState<string | null>(null);
  const problem = treeProblem(nodes);
  useEffect(() => onChange?.(nodes, problem), [nodes, problem, onChange]);
  const usable = info.models.filter((m) => m.roles.builder.ok || m.roles.adviser.ok);
  const model = (n: Pick<CrewMember, "provider_id" | "model_id">) => info.models.find((m) => memberKey(m) === memberKey(n));
  /** The model's name. A member's own name is ``called``. */
  const nameOf = (n: Pick<CrewMember, "provider_id" | "model_id">) => model(n)?.name ?? shortModel(n.model_id);
  const called = (n: Node) => n.name.trim() || roleName(n.role);
  const lead = nodes.find((n) => n.role === "orchestrator" && !n.fallback) ?? null;
  const put = (key: string, patch: Partial<Node>) => setNodes((all) => all.map((n) => (n.key === key ? { ...n, ...patch } : n)));
  const asMap = (n: Node): MapMember => ({ key: n.key, parent: n.parent, role: n.role, fallback: n.fallback, modelId: n.model_id, name: called(n), model: nameOf(n), goodAt: n.good_at || undefined });
  const names = () => nodes.map((n) => n.name);
  const full = nodes.filter((n) => !n.fallback).length >= MAX_MEMBERS;
  const open = (key: string | null) => {
    setEditing(key);
    setRemoving(null);
  };

  // "+" adds a builder on the same model as the one it reports to (or the first model that can build), and opens it
  // to be changed: one press, and the new member is where it was asked for.
  const addUnder = (head: Node | null) => {
    const like = head ?? lead;
    const same = like ? model(like) : undefined;
    const m = (same && canBe(same, "builder").ok ? same : undefined) ?? usable.find((x) => canBe(x, "builder").ok) ?? usable[0];
    if (!m) return;
    const role: Role = canBe(m, "builder").ok ? "builder" : "adviser";
    // The new member has a name of its own from the start ("Builder 3"), to be changed like everything else.
    const node: Node = { key: newKey(), parent: head?.key ?? null, role, fallback: false, provider_id: m.provider_id, model_id: m.model_id, name: nextName(names(), role), note: "", good_at: "", prompt: "" };
    setNodes((all) => [...all, node]);
    open(node.key);
  };
  const chooseLead = () => {
    const m = usable.find((x) => canBe(x, "orchestrator").ok) ?? usable[0];
    if (!m) return;
    const node: Node = { key: newKey(), parent: null, role: "orchestrator", fallback: false, provider_id: m.provider_id, model_id: m.model_id, name: nextName(names(), "orchestrator"), note: "", good_at: "", prompt: "" };
    setNodes((all) => [...all, node]);
    open(node.key);
  };
  const plus = (head: Node | null) => (
    <AddUnder
      onClick={() => addUnder(head)}
      disabled={full}
      label={full ? `A crew can have at most ${MAX_MEMBERS} members` : head ? `Add a member under ${called(head)}` : "Add a member under the orchestrator"}
    />
  );

  const subtree = (n: Node): React.ReactNode => {
    const kids = nodes.filter((x) => x.parent === n.key && !x.fallback);
    return (
      <MapTree
        key={n.key}
        label={kids.length ? `Reporting to ${called(n)}` : called(n)}
        testId="build-branch"
        add={mayHaveReports(nodes, n) ? plus(n) : undefined}
        lead={
          <MapNode
            member={asMap(n)}
            testId="build-node"
            selected={editing === n.key}
            leads={kids.length || undefined}
            sub={n.prompt ? "Has your instructions" : undefined}
            onClick={() => open(editing === n.key ? null : n.key)}
          />
        }
      >
        {kids.map(subtree)}
      </MapTree>
    );
  };

  const top = nodes.filter((n) => !n.parent && n.role !== "orchestrator" && !n.fallback);
  const edited = nodes.find((n) => n.key === editing) ?? null;
  const fallbacks = nodes.filter((n) => n.fallback);
  const usedRoles = ROLE_ORDER.filter((r) => nodes.some((n) => n.role === r && !n.fallback));
  const under = edited ? below(nodes, edited.key).length : 0;
  const remove = (key: string, reports: "up" | "all") => {
    setNodes((all) => removeNode(all, key, reports));
    open(null);
  };
  return (
    <div data-testid="crew-builder" className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1 rounded-card border border-[var(--border)]">
          <MapCanvas className="h-[min(52vh,720px)] min-h-[300px]">
            {lead ? (
              <MapTree
                label="The crew"
                testId="crew-map-builder"
                add={plus(null)}
                lead={
                  <MapNode
                    member={asMap(lead)}
                    testId="build-node"
                    selected={editing === lead.key}
                    sub={lead.prompt ? "Has your instructions" : "Hands out the work"}
                    onClick={() => open(editing === lead.key ? null : lead.key)}
                  />
                }
              >
                {top.map(subtree)}
              </MapTree>
            ) : (
              <button
                type="button"
                data-testid="map-lead"
                onClick={chooseLead}
                className={cn("flex w-40 items-center justify-center gap-1.5 rounded-card border-2 border-dashed border-[var(--border)] px-2.5 py-4 text-xs font-medium hover:border-[#D97757] hover:text-[#D97757]", muted)}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden /> Choose the orchestrator
              </button>
            )}
          </MapCanvas>
          <p className={cn("border-t border-[var(--border)] px-3 py-2 text-xs", muted)}>
            "Add" puts a new member in that spot, reporting to the one above. Each member is one agent that does one job at a time; the same model can be several
            members. The orchestrator and builders can lead others, up to {MAX_DEPTH} levels down. At most {info.max_at_once} work at the same time
            {info.uses_docker ? " in a project that uses Docker" : ""}.
          </p>
        </div>

        <div className="lg:sticky lg:top-0 lg:w-80 lg:shrink-0">
          {!edited && (
            <div data-testid="node-hint" className={cn("rounded-card border border-dashed border-[var(--border)] p-4 text-sm", muted)}>
              Click a member to choose its name, its model, its job and your own instructions for it. Each member is one agent that does one job at a time.
            </div>
          )}
          {edited && (
            <section data-testid="node-editor" aria-label={`Change ${called(edited)}`} className="flex flex-col gap-3 rounded-card border border-[#D97757]/60 p-3">
              <div className="flex items-start gap-2">
                <p className="min-w-0 flex-1 break-words text-sm font-medium text-[var(--text)]">
                  {called(edited)}
                  <span className={cn("block text-xs font-normal", muted)}>
                    {roleName(edited.role)} · {plainModel(nameOf(edited))}
                    {edited.role === "orchestrator"
                      ? " · leads the crew"
                      : edited.parent
                        ? ` · reports to ${called(nodes.find((n) => n.key === edited.parent) ?? edited)}`
                        : " · reports to the orchestrator"}
                  </span>
                </p>
                <button type="button" onClick={() => open(null)} aria-label="Close" title="Close" className={cn("inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full hover:bg-[var(--hover)]", muted)}>
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </div>
              <p className={cn("text-xs", muted)}>{ROLE_WORDS[edited.role].does}</p>
              <div>
                <label htmlFor="node-name" className="mb-1 block text-xs font-medium text-[var(--text)]">
                  Name
                </label>
                <input
                  id="node-name"
                  data-testid="node-name-input"
                  value={edited.name}
                  maxLength={NAME_MAX}
                  onChange={(e) => put(edited.key, { name: e.target.value })}
                  // Left empty, it gets the next free name of its kind again.
                  onBlur={(e) => !e.target.value.trim() && put(edited.key, { name: nextName(nodes.filter((n) => n.key !== edited.key).map((n) => n.name), edited.role, edited.fallback) })}
                  placeholder="For example: UI builder"
                  className={field}
                />
                <p className={cn("mt-1 text-xs", muted)}>What you and the orchestrator call it. Jobs are given to it by this name.</p>
              </div>
              <div>
                <label htmlFor="node-model" className="mb-1 block text-xs font-medium text-[var(--text)]">
                  Model
                </label>
                <select
                  id="node-model"
                  value={memberKey(edited)}
                  onChange={(e) => {
                    const m = info.models.find((x) => memberKey(x) === e.target.value);
                    if (m) put(edited.key, { provider_id: m.provider_id, model_id: m.model_id });
                  }}
                  className={field}
                >
                  {usable
                    .filter((m) => canBe(m, edited.role).ok)
                    .map((m) => (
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
                  <select
                    id="node-role"
                    value={edited.role}
                    onChange={(e) => {
                      const role = e.target.value as Role;
                      // A name Promptly made up follows the job ("Builder 2" becomes "Scout 1"); one you typed stays.
                      const name = isMadeUpName(edited.name, edited.role) ? nextName(nodes.filter((n) => n.key !== edited.key).map((n) => n.name), role) : edited.name;
                      // A member that isn't a builder can't keep reports: they move up to its own head.
                      setNodes((all) => all.map((n) => (n.key === edited.key ? { ...n, role, name } : role !== "builder" && n.parent === edited.key ? { ...n, parent: edited.parent } : n)));
                    }}
                    className={field}
                  >
                    {JOBS.map((r) => (
                      <option key={r} value={r} disabled={!canBe(model(edited) ?? usable[0], r).ok}>
                        {ROLE_WORDS[r].name}
                      </option>
                    ))}
                  </select>
                  {under > 0 && <p className={cn("mt-1 text-xs", muted)}>Only a builder can lead. If you change its job, the members under it move up a level.</p>}
                </div>
              )}
              {edited.role !== "orchestrator" && <GoodAt id={edited.key} idea={goodAtIdea(edited.model_id, nameOf(edited))} value={edited.good_at ?? ""} onChange={(v) => put(edited.key, { good_at: v })} />}
              <div>
                <label htmlFor="node-prompt" className="mb-1 block text-xs font-medium text-[var(--text)]">
                  Your instructions for it
                </label>
                <textarea
                  id="node-prompt"
                  value={edited.prompt ?? ""}
                  maxLength={PROMPT_MAX}
                  rows={5}
                  onChange={(e) => put(edited.key, { prompt: e.target.value })}
                  placeholder="For example: you are the creative writer in the team. Keep the tone warm and plain."
                  className={cn(field, "h-auto py-2")}
                />
                <p className={cn("mt-1 text-xs", muted)}>Added to what Promptly tells it; they can't change its tools, budget or rules.</p>
              </div>
              {edited.role !== "orchestrator" && (
                <details className="text-xs">
                  <summary className={cn("cursor-pointer", muted)}>More</summary>
                  <div className="mt-2 flex flex-col gap-3">
                    <div>
                      <label htmlFor="node-parent" className="mb-1 block text-xs font-medium text-[var(--text)]">
                        Reports to
                      </label>
                      <select id="node-parent" value={edited.parent ?? ""} onChange={(e) => put(edited.key, { parent: e.target.value || null })} className={field}>
                        {headsFor(nodes, edited).map((h) => (
                          <option key={h?.key ?? "lead"} value={h?.key ?? ""}>
                            {h ? `${called(h)} (builder)` : "The orchestrator"}
                          </option>
                        ))}
                      </select>
                    </div>
                    {edited.notebook ? (
                      <div data-testid="node-notebook">
                        <p className="mb-1 text-xs font-medium text-[var(--text)]">Its notebook</p>
                        <p className={cn("max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--border)] p-2 text-xs", muted)}>{edited.notebook}</p>
                        <p className={cn("mt-1 text-xs", muted)}>Its own short notes from earlier jobs in this project. It starts each job fresh, with these.</p>
                      </div>
                    ) : null}
                    {under > 0 && (
                      <div>
                        <label htmlFor="node-cap" className="mb-1 block text-xs font-medium text-[var(--text)]">
                          Most it and the members under it may spend (optional, US dollars)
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
                </details>
              )}
              {edited.role !== "orchestrator" &&
                (removing === edited.key ? (
                  <div role="alertdialog" aria-label="Remove a member who leads others" data-testid="remove-head" className="flex flex-col gap-2 rounded-card border border-[var(--warning-border)] bg-[var(--warning-bg)] p-3">
                    <p className="text-sm text-[var(--text)]">
                      {under} member{under === 1 ? " reports" : "s report"} to {called(edited)}. What should happen to them?
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => remove(edited.key, "up")}>
                        Move them up a level
                      </Button>
                      <Button size="sm" onClick={() => remove(edited.key, "all")}>
                        Remove them too
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>
                        Keep everything
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
                    <button
                      type="button"
                      aria-label={`Remove ${called(edited)}`}
                      onClick={() => (under ? setRemoving(edited.key) : remove(edited.key, "up"))}
                      className="inline-flex items-center gap-1.5 text-sm text-[var(--danger)] hover:underline"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden /> Remove from the crew
                    </button>
                    <Button size="sm" onClick={() => open(null)}>
                      Done
                    </Button>
                  </div>
                ))}
            </section>
          )}
        </div>
      </div>

      {usedRoles.length > 0 && (
        <details className="rounded-card border border-[var(--border)] px-3 py-2" data-testid="build-fallbacks">
          <summary className="cursor-pointer text-sm font-medium text-[var(--text)]">
            If a model can't go on{" "}
            <span className={cn("font-normal", muted)}>· {fallbacks.length ? `${fallbacks.length} fallback${fallbacks.length === 1 ? "" : "s"} chosen` : "no fallbacks chosen"}</span>
          </summary>
          <div className="mt-2 flex flex-col gap-2">
            <p className={cn("text-xs", muted)}>Its job goes to the model you choose here, with a note of the work so far. Optional.</p>
            <div className="grid gap-3 sm:grid-cols-2">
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
                          ...(m ? [{ key: newKey(), parent: null, role, fallback: true, provider_id: m.provider_id, model_id: m.model_id, name: nextName(all.filter((n) => !(n.fallback && n.role === role)).map((n) => n.name), role, true), note: "", good_at: "", prompt: "" } as Node] : []),
                        ]);
                      }}
                      className={field}
                    >
                      <option value="">None</option>
                      {info.models
                        .filter((m) => canBe(m, role).ok)
                        .map((m) => (
                          <option key={memberKey(m)} value={memberKey(m)}>
                            {m.name} ({m.provider_name})
                          </option>
                        ))}
                    </select>
                  </div>
                );
              })}
            </div>
          </div>
        </details>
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
