import { ArrowDown, ArrowUp, ChevronRight, GripVertical, ListChecks, Plus, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, IconButton, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Effort, Item, PlanAnswer, PlanLimit, PlanState, PlanStep } from "@/protocol";
import { useThread, useThreadsStore, useThreadSummary } from "@/stores";
import { useExpanded } from "@/features/timeline/model/collapse";
import { usePlanDraft } from "./plans";
import { addStep, afterLabel, EFFORTS, moveStep, patchStep, planSummary, removeStep, withoutBlank } from "./planSteps";
import { stepUsage, useProjectUsage, usedText } from "./projectUsage";
import { useTeam } from "./team";

type EffortChoice = Effort | "default";

const EFFORT_OPTIONS: { value: EffortChoice; label: string }[] = [
  { value: "default", label: "Default" },
  ...EFFORTS.map((e) => ({ value: e, label: e === "xhigh" ? "Extra high" : e[0]!.toUpperCase() + e.slice(1) })),
];

const STATE_LABEL: Record<Exclude<PlanState["state"], "proposed">, string> = {
  started: "Started",
  changes_asked: "Changes asked",
  dropped: "Dropped",
};

const card = "overflow-hidden rounded-lg border border-accent-border bg-surface";
const noteClasses = "whitespace-pre-wrap px-2.5 py-2 text-sm text-fg-muted";
/** A step's line: its number, what it is, and who gets it, under a thin rule. */
const stepRow = "border-t border-border px-2.5 py-1.5";
/** " · after 1 and 3", beside a step's title. */
function After({ after }: { after: PlanStep["after"] }) {
  const label = afterLabel(after);
  if (!label) return null;
  return (
    <span className="shrink-0 text-sm text-fg-subtle">
      <span aria-hidden>· </span>
      {label}
    </span>
  );
}

/**
 * The plan an orchestrator shows before it hands anything out: the steps, who gets each, and
 * what waits for what. While it is proposed the person can reorder, reword, reassign, add and
 * remove steps, then start it, ask for changes, or drop it. Once answered, or in a project
 * whose plans start by themselves, it is one line that opens to be read.
 */
export function TeamPlanCard({ item }: { item: Item }) {
  if (item.kind.type !== "team_plan") return null;
  const { steps, note, state, limit } = item.kind;
  if (state.state === "proposed") return <ProposedPlan item={item} steps={steps} note={note ?? null} />;
  return <AnsweredPlan item={item} steps={steps} note={note ?? null} state={state} limit={state.state === "started" ? limit : null} />;
}

/** A plan that is under way or done with: one line, with its steps behind it. */
function AnsweredPlan({ item, steps, note, state, limit }: { item: Item; steps: PlanStep[]; note: string | null; state: Exclude<PlanState, { state: "proposed" }>; limit: PlanLimit | null }) {
  const [open, toggle] = useExpanded(item.id, false);
  return (
    <section aria-label="Team plan" className={cn("overflow-hidden rounded-lg border bg-surface", limit?.paused ? "border-warning-border" : "border-border")}>
      <h3>
        <button type="button" aria-expanded={open} onClick={toggle} className="flex w-full items-center gap-2 px-2.5 py-[7px] text-left text-sm hover:bg-hover focus-ring">
          <ListChecks aria-hidden className="size-3.5 shrink-0 text-fg-subtle" />
          <span className="min-w-0 flex-1 truncate text-fg-muted">{planSummary(steps)}</span>
          <span className={cn("shrink-0", limit?.paused ? "text-warning-text" : "text-fg-subtle")}>{limit?.paused ? "Stopped at your limit" : STATE_LABEL[state.state]}</span>
          <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-fg-subtle transition-transform duration-150", open && "rotate-90")} />
        </button>
      </h3>
      {limit?.paused ? <GoOn item={item} limit={limit} /> : null}
      {open ? (
        <>
          {note ? <p className={cn(noteClasses, "border-t border-border")}>{note}</p> : null}
          <ol aria-label="Steps" className="flex flex-col">
            {steps.map((s, i) => (
              <li key={i} className={cn(stepRow, "grid grid-cols-[1rem_minmax(0,1fr)_auto] items-baseline gap-x-2 text-sm")}>
                <span className="text-right tabular-nums text-fg-subtle">{i + 1}</span>
                <span className="min-w-0">
                  <span className={cn("mr-1 [overflow-wrap:anywhere]", state.state === "dropped" ? "text-fg-muted" : "text-fg")}>{s.title}</span>
                  <After after={s.after} />
                  {s.detail ? <span className="block text-sm text-fg-subtle">{s.detail}</span> : null}
                </span>
                <span className="text-xs text-fg-muted">
                  {s.helper}
                  {s.effort ? ` · ${s.effort}` : ""}
                </span>
              </li>
            ))}
          </ol>
          {state.state === "started" ? <PlanUsed item={item} steps={steps} limit={limit} /> : null}
          {state.state === "changes_asked" ? (
            <p className="border-t border-border px-2.5 py-1.5 text-sm">
              <span className="text-fg-subtle">You asked: </span>
              <span className="whitespace-pre-wrap">{state.text}</span>
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/** A plan that has used what the person allows one plan: whether it may go on. */
function GoOn({ item, limit }: { item: Item; limit: PlanLimit }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const goOn = async () => {
    setBusy(true);
    setError(null);
    try {
      await call("team.plan_answer", { thread_id: item.thread_id, item_id: item.id, answer: { kind: "go_on" } });
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-warning-border bg-warning-soft px-2.5 py-1.5 text-sm">
      <p className="min-w-[14rem] flex-1 text-warning-text">
        It has used {Math.round(limit.used)}% of a subscription's week; you allow {limit.percent}%. Nothing more is handed out until you say so.
      </p>
      <Button size="sm" variant="primary" loading={busy} onClick={() => void goOn()}>
        Go on, up to {Math.ceil(limit.used) + limit.each}%
      </Button>
      {error ? (
        <p role="alert" className="w-full text-xs text-danger-text">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** What the plan's steps used so far, their reviews with them. */
function PlanUsed({ item, steps, limit }: { item: Item; steps: PlanStep[]; limit: PlanLimit | null }) {
  const projectId = useThreadSummary(item.thread_id)?.project_id;
  const used = useProjectUsage(projectId);
  if (!used) return null;
  const each = stepUsage({ itemId: item.id, threadId: item.thread_id, steps }, Object.values(useThreadsStore.getState().byId), used);
  const lines = each.map((u, i) => ({ n: i + 1, text: u.turns ? (usedText(u) ?? "no figures") : null })).filter((l) => l.text);
  if (!lines.length && !limit) return null;
  return (
    <p className="border-t border-border px-2.5 py-1.5 text-sm text-fg-subtle" title="In dollars at pay-as-you-go prices, to compare: your subscription is not charged this. A step's reviews count with it.">
      {lines.length ? <>Used so far: {lines.map((l) => `step ${l.n} ${l.text}`).join(" · ")}</> : null}
      {lines.length && limit ? <br /> : null}
      {limit ? `${Math.round(limit.used)}% of a subscription's week, of the ${limit.percent}% you allow` : null}
    </p>
  );
}

function Header({ steps, children }: { steps: readonly PlanStep[]; children?: ReactNode }) {
  return (
    <header className="flex items-center gap-2 bg-accent-soft px-2.5 py-[7px] text-sm text-accent-text">
      <h3 className="min-w-0 flex-1 truncate font-medium">{planSummary(steps)}</h3>
      {children}
    </header>
  );
}

function ProposedPlan({ item, steps: proposed, note }: { item: Item; steps: PlanStep[]; note: string | null }) {
  const detail = useThread(item.thread_id);
  const summary = useThreadSummary(item.thread_id);
  const team = useTeam(detail ?? summary);
  // The person's edits, until the agent sends the plan anew.
  const [steps, edit] = usePlanDraft(item.id, proposed);

  const [editing, setEditing] = useState<number | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [asking, setAsking] = useState(false);
  const [changes, setChanges] = useState("");
  const [busy, setBusy] = useState<PlanAnswer["kind"] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = async (answer: PlanAnswer) => {
    setBusy(answer.kind);
    setError(null);
    try {
      await call("team.plan_answer", { thread_id: item.thread_id, item_id: item.id, answer });
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(null);
  };

  const move = (from: number, to: number) => {
    edit(moveStep(steps, from, to));
    setEditing(null);
  };
  const helperNames = team.map((h) => h.name);

  return (
    <div className="flex flex-col gap-1.5">
      <section aria-label="Team plan" className={card}>
        <Header steps={steps}>
          <span className="shrink-0">Waiting for you</span>
        </Header>
        {note ? <p className={noteClasses}>{note}</p> : null}
        <ol aria-label="Steps" className="flex flex-col">
          {steps.map((s, i) => {
            const names = helperNames.includes(s.helper) || !s.helper ? helperNames : [...helperNames, s.helper];
            const name = s.title.trim() || `step ${i + 1}`;
            return (
              <li
                key={i}
                aria-label={`Step ${i + 1}`}
                onDragOver={(e) => {
                  if (dragging === null) return;
                  e.preventDefault();
                  setOver(i);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragging !== null) move(dragging, i);
                  setDragging(null);
                  setOver(null);
                }}
                className={cn(
                  stepRow,
                  "group/step grid grid-cols-[auto_1rem_minmax(0,1fr)_auto] items-center gap-x-2",
                  dragging === i && "opacity-50",
                  over === i && dragging !== null && dragging !== i && "bg-accent-soft",
                )}
              >
                <span
                  draggable
                  aria-hidden
                  title="Drag to reorder"
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", String(i));
                    setDragging(i);
                  }}
                  onDragEnd={() => {
                    setDragging(null);
                    setOver(null);
                  }}
                  className="-ml-1 flex h-5 w-4 shrink-0 cursor-grab items-center justify-center text-fg-subtle hover:text-fg active:cursor-grabbing"
                >
                  <GripVertical className="size-3.5" />
                </span>
                <span className="text-right text-sm tabular-nums text-fg-subtle">{i + 1}</span>
                <span className="min-w-0">
                  <span className="flex min-w-0 items-baseline gap-1">
                    {editing === i || s.title === "" ? (
                      <TitleField
                        key={s.title}
                        value={s.title}
                        index={i}
                        focus={editing === i}
                        onSave={(title) => {
                          edit(patchStep(steps, i, { title }));
                          setEditing(null);
                        }}
                        onCancel={() => setEditing(null)}
                      />
                    ) : (
                      <button
                        type="button"
                        title="Edit the title"
                        aria-label={`Edit the title of step ${i + 1}: ${s.title}`}
                        onClick={() => setEditing(i)}
                        className="min-w-0 rounded-sm text-left text-sm text-fg [overflow-wrap:anywhere] hover:bg-hover focus-ring"
                      >
                        {s.title}
                      </button>
                    )}
                    <After after={s.after} />
                  </span>
                  {s.detail ? <span className="block text-sm text-fg-subtle">{s.detail}</span> : null}
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {/* Quiet until the row is pointed at or holds the focus; the keyboard still reaches them. */}
                  <span className="touch-shown flex items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover/step:opacity-100 group-focus-within/step:opacity-100">
                    <IconButton size="xs" label={`Move ${name} up`} icon={<ArrowUp />} aria-disabled={i === 0} className={cn(i === 0 && "opacity-40")} onClick={() => move(i, i - 1)} />
                    <IconButton
                      size="xs"
                      label={`Move ${name} down`}
                      icon={<ArrowDown />}
                      aria-disabled={i === steps.length - 1}
                      className={cn(i === steps.length - 1 && "opacity-40")}
                      onClick={() => move(i, i + 1)}
                    />
                  </span>
                  <Select
                    size="sm"
                    aria-label={`Helper for ${name}`}
                    placeholder="Choose a helper"
                    className="w-[108px] shadow-none"
                    value={s.helper || undefined}
                    onChange={(helper) => edit(patchStep(steps, i, { helper }))}
                    options={names.map((n) => ({ value: n, label: n }))}
                  />
                  <Select<EffortChoice>
                    size="sm"
                    aria-label={`Effort for ${name}`}
                    className="min-w-[62px] shadow-none"
                    value={s.effort ?? "default"}
                    onChange={(v) => edit(patchStep(steps, i, { effort: v === "default" ? null : v }))}
                    options={EFFORT_OPTIONS}
                  />
                  <IconButton
                    size="xs"
                    label={`Remove ${name}`}
                    icon={<X />}
                    className="text-fg-subtle"
                    onClick={() => {
                      edit(removeStep(steps, i));
                      setEditing(null);
                    }}
                  />
                </span>
              </li>
            );
          })}
        </ol>
        <div className={cn(stepRow, "flex flex-col gap-2")}>
          {asking ? (
            <div className="flex flex-col gap-1.5">
              <Textarea
                autoFocus
                aria-label="What should change"
                placeholder="What should change in the plan?"
                value={changes}
                onChange={(e) => setChanges(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && changes.trim()) void send({ kind: "changes", text: changes.trim() });
                  if (e.key === "Escape") setAsking(false);
                }}
              />
              <div className="flex items-center justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setAsking(false)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  loading={busy === "changes"}
                  onClick={() => {
                    if (changes.trim()) void send({ kind: "changes", text: changes.trim() });
                    else setError("Say what should change first.");
                  }}
                >
                  Send
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <button
                type="button"
                onClick={() => {
                  edit(addStep(steps, helperNames[0] ?? ""));
                  setEditing(steps.length);
                }}
                className="inline-flex items-center gap-1 rounded-sm text-sm text-fg-muted hover:text-fg focus-ring"
              >
                <Plus aria-hidden className="size-3.5" />
                Add a step
              </button>
              <span className="flex-1" />
              <button
                type="button"
                disabled={busy === "drop"}
                aria-busy={busy === "drop" || undefined}
                onClick={() => void send({ kind: "drop" })}
                className="rounded-sm px-1 text-sm text-fg-muted hover:text-fg focus-ring disabled:opacity-50"
              >
                Drop
              </button>
              <Button size="sm" aria-expanded={asking} onClick={() => setAsking(true)}>
                Ask for changes
              </Button>
              <Button variant="primary" size="sm" className="px-3" loading={busy === "start"} onClick={() => void send({ kind: "start", steps: withoutBlank(steps) })}>
                Start
              </Button>
            </div>
          )}
          {error ? (
            <p role="alert" className="text-xs text-danger-text">
              {error}
            </p>
          ) : null}
        </div>
      </section>
      <p className="px-0.5 text-sm text-fg-subtle">Each step opens as its own chat under Main, in its own worktree. Finished work is checked, then merged back here.</p>
    </div>
  );
}

/** A step's title as a text field: Enter and clicking away keep it, Esc leaves it as it was. */
function TitleField({ value, index, focus, onSave, onCancel }: { value: string; index: number; focus: boolean; onSave: (v: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focus) return;
    ref.current?.focus();
    ref.current?.select();
  }, [focus]);
  const commit = () => {
    const next = text.trim();
    if (next === value) onCancel();
    else onSave(next);
  };
  return (
    <Input
      ref={ref}
      size="sm"
      className="min-w-0 flex-1"
      aria-label={`Title of step ${index + 1}`}
      placeholder="What should be done"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") {
          setText(value);
          onCancel();
        }
      }}
      onBlur={commit}
    />
  );
}
