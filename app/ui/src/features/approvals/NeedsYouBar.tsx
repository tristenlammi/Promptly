import { Bell } from "lucide-react";
import { Button, Kbd } from "@/components/ui";
import { useChord } from "@/lib/keys";
import { useShallow } from "zustand/react/shallow";
import type { Item } from "@/protocol";
import { useThreadDetail, useThreadDetailStore, useThreadsStore } from "@/stores";
import { APPROVAL_ACTIONS } from "./actions";
import { useOpenRequests } from "./openRequests";
import { sendDecision, useCardMounted, useSending } from "./send";
import { useRequestShortcuts } from "./shortcuts";
import { forTeamExplanation, forThreadExplanation, requestSummary } from "./summary";
import { useInTeam } from "@/features/team/team";
import { variantsReadyToChoose } from "@/features/team/variantPictures";

function showCard(requestId: string) {
  const el = document.querySelector<HTMLElement>(`[data-request-id="${CSS.escape(requestId)}"]`);
  el?.scrollIntoView({ block: "center", behavior: "smooth" });
  el?.focus({ preventScroll: true });
}

/** Scrolls to the team's plan or its versions, when its card is on the page (the timeline draws only what is near). */
function showPlan(itemId: string) {
  const el = document.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(itemId)}"]`);
  el?.scrollIntoView({ block: "center", behavior: "smooth" });
}

/** The id of the thread's latest team plan that still waits for an answer, if there is one. */
function useProposedPlan(threadId: string): string | null {
  return useThreadDetailStore((s) => {
    const d = s.details[threadId]?.data;
    if (!d) return null;
    for (let i = d.itemIds.length - 1; i >= 0; i--) {
      const it = d.items[d.itemIds[i]!];
      if (it?.kind.type === "team_plan") return it.kind.state.state === "proposed" ? it.id : null;
    }
    return null;
  });
}

/** The id of the thread's latest set of versions, when all of them are done and one can be chosen. */
function useReadyVariants(threadId: string): string | null {
  return useThreadDetailStore((s) => {
    const d = s.details[threadId]?.data;
    if (!d) return null;
    for (let i = d.itemIds.length - 1; i >= 0; i--) {
      const it = d.items[d.itemIds[i]!];
      if (it?.kind.type === "variants") return variantsReadyToChoose(it) ? it.id : null;
    }
    return null;
  });
}

/**
 * A slim bar for above the composer: "Waiting for you: approve `npm test`?" with the same
 * answers, so a request scrolled out of view can still be answered. Renders nothing when
 * nothing waits. Mount it once per open thread, with the thread's id.
 */
export function NeedsYouBar({ threadId }: { threadId: string }) {
  const open = useOpenRequests(threadId);
  // Helpers work on while the thread's agent is free, so what they ask is shown here too:
  // their own cards may be far up the thread by then.
  const runs = useThreadsStore(
    useShallow((s) =>
      Object.values(s.byId)
        .filter((t) => t.helper?.of === threadId && t.status === "needs_you")
        .map((t) => t.id),
    ),
  );
  const planId = useProposedPlan(threadId);
  const first = open[0];
  const variantsId = useReadyVariants(threadId);
  if (!first && !runs.length && !planId && !variantsId) return null;
  return (
    <>
      {variantsId ? (
        <div role="status" className="sticky bottom-0 z-10 flex items-center gap-3 rounded-lg border border-warning-border bg-warning-soft px-3 py-1.5 text-sm shadow-sm">
          <Bell className="size-3.5 shrink-0 text-warning-text" />
          <span className="min-w-0 flex-1 truncate font-medium text-warning-text">Versions are ready to choose from</span>
          <Button size="sm" variant="primary" onClick={() => showPlan(variantsId)}>
            Show
          </Button>
        </div>
      ) : null}
      {planId ? (
        <div role="status" className="sticky bottom-0 z-10 flex items-center gap-3 rounded-lg border border-warning-border bg-warning-soft px-3 py-1.5 text-sm shadow-sm">
          <Bell className="size-3.5 shrink-0 text-warning-text" />
          <span className="min-w-0 flex-1 truncate font-medium text-warning-text">The plan is waiting for you</span>
          <Button size="sm" variant="primary" onClick={() => showPlan(planId)}>
            Show
          </Button>
        </div>
      ) : null}
      {first ? <Bar item={first} more={open.length - 1} /> : null}
      {runs.map((id) => (
        <HelperBar key={id} runId={id} />
      ))}
    </>
  );
}

/** What one helper is waiting for. */
function HelperBar({ runId }: { runId: string }) {
  useThreadDetail(runId);
  const open = useOpenRequests(runId);
  const name = useThreadsStore((s) => s.byId[runId]?.helper?.name);
  const first = open[0];
  if (!first) return null;
  return <Bar item={first} more={open.length - 1} who={name} />;
}

function Bar({ item, more, who }: { item: Item; more: number; who?: string }) {
  const k = item.kind;
  const requestId = k.type === "approval" || k.type === "question" ? k.request_id : "";
  const { busy, error } = useSending(requestId);
  const cardOnScreen = useCardMounted(requestId);
  const approvalReq = k.type === "approval" ? k.request : null;
  const isPlan = approvalReq?.type === "plan";
  const inTeam = useInTeam(item.thread_id);
  const always = inTeam ? "approve_for_team" : "approve_for_thread";
  const decide = (type: "approve" | "approve_for_thread" | "approve_for_team" | "deny") =>
    void sendDecision(item, requestId, type === "deny" ? { type: "deny", message: null } : { type });
  const approveChord = useChord(APPROVAL_ACTIONS.approve);
  const denyChord = useChord(APPROVAL_ACTIONS.deny);

  // The card takes the keys while it is on screen; the bar only when it is not.
  useRequestShortcuts(item, !!approvalReq && !cardOnScreen && !busy, {
    approve: () => decide("approve"),
    approveForThread: approvalReq && !isPlan ? () => decide(always) : undefined,
    deny: () => (isPlan ? showCard(requestId) : decide("deny")),
  });

  let text: string;
  if (k.type === "question") text = k.questions.length === 1 ? "the agent has a question" : `the agent has ${k.questions.length} questions`;
  else if (approvalReq?.type === "plan") text = "start building from the plan?";
  else if (approvalReq?.type === "command") text = "run";
  else if (approvalReq?.type === "file_change") text = "change";
  else text = "use";

  return (
    <div
      role="status"
      className="sticky bottom-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-warning-border bg-warning-soft px-3 py-1.5 text-sm shadow-sm"
    >
      <Bell className="size-3.5 shrink-0 text-warning-text" />
      <div className="flex min-w-0 flex-1 basis-60 items-baseline gap-1">
        <span className="shrink-0 font-medium text-warning-text">{who ? `${who} is waiting for you:` : "Waiting for you:"}</span>
        {approvalReq && approvalReq.type !== "plan" ? (
          <span className="min-w-0 truncate" title={requestSummary(approvalReq)}>
            {text} <span className="font-mono text-xs">{requestSummary(approvalReq)}</span>?
          </span>
        ) : (
          <span className="min-w-0 truncate">{text}</span>
        )}
        {more > 0 ? <span className="shrink-0 text-xs text-fg-subtle">+{more} more</span> : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {approvalReq ? (
          <>
            <Button size="sm" variant="primary" loading={busy} onClick={() => decide("approve")}>
              {isPlan ? "Start building" : "Approve"}
              {approveChord && !busy ? <Kbd chord={approveChord} className="opacity-80" /> : null}
            </Button>
            {!isPlan ? (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => decide(always)}
                title={(inTeam ? forTeamExplanation(approvalReq) : forThreadExplanation(approvalReq)) ?? undefined}
              >
                {inTeam ? "Always for the team" : "For this thread"}
              </Button>
            ) : null}
            <Button size="sm" disabled={busy} onClick={() => (isPlan ? showCard(requestId) : decide("deny"))}>
              {isPlan ? "Keep planning" : "Deny"}
              {!isPlan && denyChord ? <Kbd chord={denyChord} /> : null}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="primary" onClick={() => showCard(requestId)}>
            Answer
          </Button>
        )}
      </div>
      {error ? (
        <p role="alert" className="basis-full text-xs text-danger-text">
          {error}
        </p>
      ) : null}
    </div>
  );
}
