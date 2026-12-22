import { Ban, Check, ShieldQuestion, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, Kbd, Textarea } from "@/components/ui";
import { cn } from "@/lib/cn";
import { useChord } from "@/lib/keys";
import type { ApprovalDecision, Item } from "@/protocol";
import { useThreadDetailStore } from "@/stores";
import { APPROVAL_ACTIONS } from "./actions";
import { isOpenRequest } from "./openRequests";
import { RequestBody } from "./RequestBody";
import { markCardMounted, sendDecision, useSending, useSettled } from "./send";
import { useRequestShortcuts } from "./shortcuts";
import { DEFAULT_PLAN_NOTE, decisionText, forTeamExplanation, forThreadExplanation, requestSummary, requestTitle } from "./summary";
import { useInTeam } from "@/features/team/team";

type ApprovalKind = Extract<Item["kind"], { type: "approval" }>;

/** The agent wants a yes. Open: what, why and the buttons. Decided: one quiet line. */
export function ApprovalCard({ item }: { item: Item }) {
  if (item.kind.type !== "approval") return null;
  return isOpenRequest(item) ? <OpenApproval item={item} /> : <DecidedApproval item={item} />;
}

function DecidedApproval({ item }: { item: Item }) {
  const k = item.kind as ApprovalKind;
  const d = k.decision;
  const denied = d?.type === "deny";
  const summary = requestSummary(k.request);
  let text: string;
  if (d) text = decisionText(d, k.request);
  else text = item.status === "in_progress" ? "Waiting" : "Stopped before you answered";
  const note = d?.type === "deny" ? d.message : null;
  return (
    <div data-request-id={k.request_id} className="flex items-start gap-2 px-1 py-0.5 text-sm text-fg-muted">
      {d ? denied ? <X className="mt-0.5 size-3.5 shrink-0 text-danger-text" /> : <Check className="mt-0.5 size-3.5 shrink-0 text-success-text" /> : <Ban className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" />}
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <span className="text-fg">{text}</span>
        {k.request.type !== "plan" ? <span title={k.request.type === "command" ? k.request.command : undefined}>{": "}<span className="font-mono text-xs">{summary}</span></span> : null}
        {note ? <span className="block text-xs italic text-fg-subtle">“{note}”</span> : null}
      </div>
    </div>
  );
}

function usePreviousItem(item: Item): Item | undefined {
  return useThreadDetailStore((s) => {
    const d = s.details[item.thread_id]?.data;
    if (!d) return undefined;
    const i = d.itemIds.indexOf(item.id);
    const prev = i > 0 ? d.itemIds[i - 1] : undefined;
    return prev ? d.items[prev] : undefined;
  });
}

function OpenApproval({ item }: { item: Item }) {
  const k = item.kind as ApprovalKind;
  const r = k.request;
  const isPlan = r.type === "plan";
  const { busy, error } = useSending(k.request_id);
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const noteField = useRef<HTMLTextAreaElement>(null);
  const prev = usePreviousItem(item);
  const planShownAbove = isPlan && prev?.kind.type === "plan" && prev.kind.markdown.trim() === r.markdown.trim();

  // One that has only just been asked may have come up under the pointer.
  const settled = useSettled(() => (Math.abs(Date.now() - item.created_at) < 5_000 ? performance.now() : 0));
  const decide = (d: ApprovalDecision) => {
    if (settled()) void sendDecision(item, k.request_id, d);
  };
  const approve = () => decide({ type: "approve" });
  // In a thread with a team an "always" is for the whole team, and the app keeps it.
  const inTeam = useInTeam(item.thread_id);
  const forThread = isPlan ? undefined : () => decide({ type: inTeam ? "approve_for_team" : "approve_for_thread" });
  const deny = () => (isPlan ? openNote() : decide({ type: "deny", message: null }));
  const openNote = () => {
    setNoting(true);
    requestAnimationFrame(() => noteField.current?.focus());
  };
  const sendNote = () => {
    const text = note.trim();
    decide({ type: "deny", message: text || (isPlan ? DEFAULT_PLAN_NOTE : null) });
  };

  useEffect(() => markCardMounted(k.request_id), [k.request_id]);
  useRequestShortcuts(item, !busy, { approve, approveForThread: forThread, deny, denyWithNote: openNote });

  // A request that just arrived takes focus, unless the person is typing somewhere.
  useEffect(() => {
    if (Math.abs(Date.now() - item.created_at) > 15_000) return;
    const a = document.activeElement;
    const typing = a instanceof HTMLElement && (a.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(a.tagName));
    if (typing) return;
    primary.current?.focus();
  }, [item.created_at]);

  const approveChord = useChord(APPROVAL_ACTIONS.approve);
  const threadChord = useChord(APPROVAL_ACTIONS.approveForThread);
  const denyChord = useChord(APPROVAL_ACTIONS.deny);
  const explanation = inTeam ? forTeamExplanation(r) : forThreadExplanation(r);

  return (
    <section
      ref={root}
      tabIndex={-1}
      data-request-id={k.request_id}
      data-open-request
      aria-label={requestTitle(r)}
      className="rounded-lg border border-border border-l-[3px] border-l-warning bg-surface shadow-sm outline-none"
    >
      <header className="flex items-center gap-2 px-3 pt-2.5 text-sm">
        <ShieldQuestion className="size-4 shrink-0 text-warning-text" />
        <h3 className="font-medium [overflow-wrap:anywhere]">{requestTitle(r)}</h3>
        <span className="ml-auto shrink-0 text-xs text-warning-text">Waiting for you</span>
      </header>
      <div className="px-3 py-2">
        <RequestBody request={r} hidePlan={planShownAbove} />
      </div>
      <div className="flex flex-col gap-2 border-t border-border-subtle px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button ref={primary} variant="primary" size="md" loading={busy} onClick={approve}>
            {isPlan ? "Start building" : "Approve"}
            {approveChord && !busy ? <Kbd chord={approveChord} className="opacity-80" /> : null}
          </Button>
          {forThread ? (
            <Button disabled={busy} onClick={forThread}>
              {inTeam ? "Always for the team" : "Approve for this thread"}
              {threadChord ? <Kbd chord={threadChord} /> : null}
            </Button>
          ) : null}
          {isPlan ? (
            <Button disabled={busy} onClick={openNote}>
              Keep planning
            </Button>
          ) : (
            <>
              <Button disabled={busy} onClick={deny}>
                Deny
                {denyChord ? <Kbd chord={denyChord} /> : null}
              </Button>
              <Button variant="ghost" disabled={busy} onClick={openNote} aria-expanded={noting}>
                Deny with a note
              </Button>
            </>
          )}
        </div>
        {explanation ? <p className="text-xs text-fg-subtle">{explanation}</p> : null}
        {noting ? (
          <div className={cn("flex flex-col gap-1.5")}>
            <Textarea
              ref={noteField}
              aria-label={isPlan ? "What should change in the plan" : "Note for the agent"}
              placeholder={isPlan ? "What should change in the plan?" : "Tell the agent what to do instead"}
              minRows={2}
              maxRows={6}
              value={note}
              disabled={busy}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  sendNote();
                } else if (e.key === "Escape") {
                  e.stopPropagation();
                  setNoting(false);
                }
              }}
            />
            <div className="flex gap-2">
              <Button size="sm" variant="danger" loading={busy} onClick={sendNote}>
                {isPlan ? "Send and keep planning" : "Deny with this note"}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setNoting(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="rounded-md border border-danger-border bg-danger-soft px-2 py-1 text-xs text-danger-text">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}
