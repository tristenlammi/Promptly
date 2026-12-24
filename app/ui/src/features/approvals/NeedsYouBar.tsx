import { Bell } from "lucide-react";
import { useMemo, useState } from "react";
import { Button, Kbd } from "@/components/ui";
import { useChord } from "@/lib/keys";
import { useShallow } from "zustand/react/shallow";
import type { Item } from "@/protocol";
import { useThreadDetail, useThreadDetailStore, useThreadsStore } from "@/stores";
import { APPROVAL_ACTIONS } from "./actions";
import { isKept, useOpenRequestsOf } from "./openRequests";
import { sendDecision, useCardMounted, useSending, useSettled } from "./send";
import { useRequestShortcuts } from "./shortcuts";
import { forTeamExplanation, forThreadExplanation, requestSummary } from "./summary";
import { showHelper } from "@/features/team/focus";
import { revealItem } from "@/features/timeline/reveal";
import { usePausedPlan, useProposedPlan } from "@/features/team/plans";
import { useInTeam } from "@/features/team/team";
import { variantsReadyToChoose } from "@/features/team/variantPictures";
import { helperTask } from "@/features/sidebar/model";

/** Scrolls to a request's card. One far up is not on the page: the timeline draws only what is near. */
function showCard(item: Item, requestId: string) {
  const el = document.querySelector<HTMLElement>(`[data-request-id="${CSS.escape(requestId)}"]`);
  if (!el) return revealItem(item.thread_id, item.id);
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.focus({ preventScroll: true });
}

/** Scrolls to the team's plan or its versions. */
function showPlan(threadId: string, itemId: string) {
  const el = document.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(itemId)}"]`);
  if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
  else revealItem(threadId, itemId);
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
 *
 * One request at a time, the one that has waited longest, and it stays until it is answered:
 * another that arrives is counted beside it and moves no button.
 */
export function NeedsYouBar({ threadId }: { threadId: string }) {
  // Helpers work on while the thread's agent is free, so what they ask is shown here too:
  // their own cards are in the side panel.
  const runs = useThreadsStore(
    useShallow((s) =>
      Object.values(s.byId)
        .filter((t) => t.helper?.of === threadId && t.status === "needs_you")
        .map((t) => t.id),
    ),
  );
  const planId = useProposedPlan(threadId);
  const pausedId = usePausedPlan(threadId);
  const variantsId = useReadyVariants(threadId);
  const open = useOpenRequestsOf(useMemo(() => [threadId, ...runs], [threadId, runs]));
  const [heldId, setHeldId] = useState<string | null>(null);
  const shown = open.find((i) => i.id === heldId) ?? open[0];
  if ((shown?.id ?? null) !== heldId) setHeldId(shown?.id ?? null);
  return (
    <>
      {runs.map((id) => (
        <LoadRun key={id} runId={id} />
      ))}
      {variantsId ? (
        <div role="status" className="sticky bottom-0 z-10 flex items-center gap-3 rounded-lg border border-warning-border bg-warning-soft px-3 py-1.5 text-sm shadow-sm">
          <Bell className="size-3.5 shrink-0 text-warning-text" />
          <span className="min-w-0 flex-1 truncate font-medium text-warning-text">Versions are ready to choose from</span>
          <Button size="sm" variant="primary" onClick={() => showPlan(threadId, variantsId)}>
            Show
          </Button>
        </div>
      ) : null}
      {planId ? (
        <div role="status" className="sticky bottom-0 z-10 flex items-center gap-3 rounded-lg border border-warning-border bg-warning-soft px-3 py-1.5 text-sm shadow-sm">
          <Bell className="size-3.5 shrink-0 text-warning-text" />
          <span className="min-w-0 flex-1 truncate font-medium text-warning-text">The plan is waiting for you</span>
          <Button size="sm" variant="primary" onClick={() => showPlan(threadId, planId)}>
            Show
          </Button>
        </div>
      ) : null}
      {pausedId ? (
        <div role="status" className="sticky bottom-0 z-10 flex items-center gap-3 rounded-lg border border-warning-border bg-warning-soft px-3 py-1.5 text-sm shadow-sm">
          <Bell className="size-3.5 shrink-0 text-warning-text" />
          <span className="min-w-0 flex-1 truncate font-medium text-warning-text">The plan has used what you allow one plan</span>
          <Button size="sm" variant="primary" onClick={() => showPlan(threadId, pausedId)}>
            Show
          </Button>
        </div>
      ) : null}
      {shown ? <Bar key={shown.id} item={shown} more={open.length - 1} ofHelper={shown.thread_id !== threadId} /> : null}
    </>
  );
}

/** Has a helper's thread loaded, so that what it waits for is known. */
function LoadRun({ runId }: { runId: string }) {
  useThreadDetail(runId);
  return null;
}

function Bar({ item, more, ofHelper }: { item: Item; more: number; ofHelper: boolean }) {
  // Helpers are told apart by their work: several can run on one model and share its name.
  const who = useThreadsStore((s) => {
    const t = ofHelper ? s.byId[item.thread_id] : undefined;
    return t?.helper ? `${helperTask(t)} (${t.helper.name})` : null;
  });
  const k = item.kind;
  const requestId = k.type === "approval" || k.type === "question" ? k.request_id : "";
  const { busy, error } = useSending(requestId);
  const cardOnScreen = useCardMounted(requestId);
  // A helper's card is in the side panel, not in the chat.
  const show = () => (ofHelper && !cardOnScreen ? showHelper(item.thread_id) : showCard(item, requestId));
  const approvalReq = k.type === "approval" ? k.request : null;
  const isPlan = approvalReq?.type === "plan";
  const inTeam = useInTeam(item.thread_id);
  const always = inTeam ? "approve_for_team" : "approve_for_thread";
  const settled = useSettled(() => performance.now());
  const decide = (type: "approve" | "approve_for_thread" | "approve_for_team" | "deny") => {
    if (settled()) void sendDecision(item, requestId, type === "deny" ? { type: "deny", message: null } : { type });
  };
  const approveChord = useChord(APPROVAL_ACTIONS.approve);
  const denyChord = useChord(APPROVAL_ACTIONS.deny);

  // The card takes the keys while it is on screen; the bar only when it is not.
  useRequestShortcuts(item, !!approvalReq && !cardOnScreen && !busy, {
    approve: () => decide("approve"),
    approveForThread: approvalReq && !isPlan ? () => decide(always) : undefined,
    deny: () => (isPlan ? show() : decide("deny")),
  });

  let text: string;
  if (k.type === "question" && isKept(k.request_id)) text = k.questions.length === 1 ? k.questions[0]!.text : `${k.questions.length} questions`;
  else if (k.type === "question") text = k.questions.length === 1 ? "the agent has a question" : `the agent has ${k.questions.length} questions`;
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
        <span className="max-w-[60%] shrink-0 truncate font-medium text-warning-text" title={who ?? undefined}>
          {who ? `${who}:` : "Waiting for you:"}
        </span>
        {approvalReq && approvalReq.type !== "plan" ? (
          <span className="min-w-0 truncate" title={requestSummary(approvalReq)}>
            {text} <span className="font-mono text-xs">{requestSummary(approvalReq)}</span>?
          </span>
        ) : (
          <span className="min-w-0 truncate" title={text}>
            {text}
          </span>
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
            <Button size="sm" disabled={busy} onClick={() => (isPlan ? show() : decide("deny"))}>
              {isPlan ? "Keep planning" : "Deny"}
              {!isPlan && denyChord ? <Kbd chord={denyChord} /> : null}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="primary" onClick={show}>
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
