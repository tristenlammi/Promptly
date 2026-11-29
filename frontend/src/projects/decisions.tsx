import { Check, CircleHelp } from "lucide-react";
import { useContext, useEffect, useState } from "react";

import type { Ask, AskAnswer } from "@/api/projects";
import { Button } from "@/components/shared/Button";
import { cn } from "@/utils/cn";

import { ProposalContext, ProposedTeam } from "./proposal";

/**
 * Decisions the AI asked the owner for.
 *
 * ``DecisionCard`` sits in the conversation where the question was asked: an
 * open one shows the question, a button per option with what it leads to,
 * the AI's recommendation, and "Something else"; an answered one is one line
 * with the choice. A decision is shown once, there. While an open one's card
 * is scrolled out of view, ``DecisionCue`` is one slim line by the message
 * box that brings it back.
 *
 * Titles, questions and options are the AI's words: drawn as plain text.
 */

const card = "rounded-card border border-[var(--border)] bg-[var(--surface)]";
const muted = "text-[var(--text-muted)]";
/** The brand's terracotta, for the one thing to press. */
export const BRAND = "#D97757";

/** The choice of an answered decision, in a few words. */
export function answerWords(ask: Ask): string {
  const a = ask.answer;
  if (!a) return ask.status === "cancelled" ? "No longer needed: the work it was asked for was stopped" : "Waiting for your answer";
  if (a.by === "default") return `${a.text} · chosen for you${a.minutes ? ` after ${a.minutes} minute${a.minutes === 1 ? "" : "s"} with no answer` : ""}`;
  return a.changed ? `${a.text} · you changed this` : a.text;
}

/** Who asked, for a question a head of the crew put for its own part of the work: "Builder 1 asks". Null: the orchestrator's own (said nowhere). */
export function askedByWords(ask: Ask, seats?: Record<string, string>): string | null {
  if (!ask.job_id) return null;
  return `${seats?.[ask.job_id] || "A crew member"} asks`;
}

/** "2 decisions waiting". */
export function waitingWords(n: number): string {
  return `${n} decision${n === 1 ? "" : "s"} waiting`;
}

/** What waits for this answer, as the AI said it. */
export function blocksWords(ask: Ask): string {
  if (ask.blocks.everything) return "Everything waits for this answer.";
  return ask.blocks.work ? `Waiting for this: ${ask.blocks.work}. The rest goes on.` : "The rest of the work goes on.";
}

/** The browser tab's title with the count in front: "(2) Shop site". */
export function tabTitle(name: string, open: number): string {
  return open > 0 ? `(${open}) ${name}` : name;
}

function Options({
  ask,
  picked,
  disabled,
  onPick,
  onOther,
}: {
  ask: Ask;
  /** The option chosen so far (an index), or "other" while the text box is open. */
  picked: number | "other" | null;
  disabled?: boolean;
  onPick: (option: number) => void;
  onOther?: () => void;
}) {
  return (
    <div className="flex flex-col gap-2" role="group" aria-label={`Options for ${ask.title}`}>
      {ask.options.map((o, i) => {
        const on = picked === i;
        return (
          <button
            key={i}
            type="button"
            data-testid="decision-option"
            data-picked={on || undefined}
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onPick(i)}
            className={cn(
              "flex min-h-[44px] w-full flex-col items-start gap-0.5 rounded-xl border px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-60",
              on ? "border-[#D97757] bg-[#D97757]/10" : "border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--hover)]"
            )}
          >
            <span className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="break-words text-sm font-semibold text-[var(--text)]">{o.label}</span>
              {ask.recommended === i && (
                <span data-testid="recommended" className="rounded-full px-2 py-0.5 text-[11px] font-semibold text-white" style={{ backgroundColor: BRAND }}>
                  Recommended
                </span>
              )}
              {on && <Check className="ml-auto h-4 w-4 shrink-0" style={{ color: BRAND }} aria-hidden />}
            </span>
            <span className={cn("break-words text-xs", muted)}>{o.leads_to}</span>
          </button>
        );
      })}
      {ask.allow_other && onOther && (
        <button
          type="button"
          data-testid="decision-other"
          aria-pressed={picked === "other"}
          disabled={disabled}
          onClick={onOther}
          className={cn(
            "min-h-[40px] w-full rounded-xl border border-dashed px-3 py-2 text-left text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-60",
            picked === "other" ? "border-[#D97757] text-[var(--text)]" : "border-[var(--border)] text-[var(--text)] hover:bg-[var(--hover)]"
          )}
        >
          Something else
        </button>
      )}
    </div>
  );
}

function OwnWords({ id, value, onChange, disabled }: { id: string; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-[var(--text)]">
        Say what you want instead
      </label>
      <textarea
        id={id}
        data-testid="decision-own-words"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={2}
        maxLength={2000}
        disabled={disabled}
        className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[16px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none md:text-sm"
        placeholder="In your own words"
      />
    </div>
  );
}

// ------------------------------------------------------------------ the card in the conversation

export function DecisionCard({
  ask,
  busy,
  onAnswer,
  by,
  error,
}: {
  ask: Ask;
  busy?: boolean;
  onAnswer: (answer: AskAnswer) => void;
  /** "Builder 1 asks": a head's own question. */
  by?: string | null;
  /** The last answer couldn't be sent, and for which decision: said on that card. */
  error?: { id: string; text: string } | null;
}) {
  const [changing, setChanging] = useState(false);
  const [other, setOther] = useState<string | null>(null);
  const proposal = useContext(ProposalContext);
  // Once the answer is in, the card closes again.
  useEffect(() => {
    setChanging(false);
    setOther(null);
  }, [ask.status, ask.answer?.text, ask.answer?.by]);

  if (ask.status !== "open" && !changing) {
    return (
      <div data-testid="decision-card" data-ask={ask.id} data-status={ask.status} className={cn(card, "flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2")}>
        <Check className={cn("h-3.5 w-3.5 shrink-0", ask.status === "answered" ? "text-[var(--success)]" : muted)} aria-hidden />
        <span className={cn("text-xs font-semibold", muted)}>
          Decision {ask.n}
          {by ? <span data-testid="decision-by"> · {by}</span> : null}
        </span>
        <span className="min-w-0 break-words text-sm text-[var(--text)]">
          <span className="font-medium">{ask.title}:</span> <span data-testid="decision-answer">{answerWords(ask)}</span>
        </span>
        {ask.status === "answered" && (
          <button type="button" onClick={() => setChanging(true)} className="ml-auto shrink-0 text-xs font-medium text-[var(--accent-text,var(--accent))] hover:underline">
            Change
          </button>
        )}
      </div>
    );
  }
  return (
    <section data-testid="decision-card" data-ask={ask.id} data-status={changing ? "changing" : "open"} aria-label={`Decision ${ask.n}: ${ask.title}`} className={cn(card, "flex flex-col gap-3 p-4")} style={{ borderLeft: `3px solid ${BRAND}` }}>
      <div>
        <p className={cn("flex items-center gap-1.5 text-xs font-medium", muted)}>
          <CircleHelp className="h-3.5 w-3.5" aria-hidden />
          {by ? (
            <span data-testid="decision-by" className="font-semibold text-[var(--text)]">
              {by} ·
            </span>
          ) : null}{" "}
          Decision {ask.n} · {changing ? "change your answer" : "your call"}
        </p>
        <h3 className="mt-1 break-words text-base font-semibold text-[var(--text)]">{ask.title}</h3>
        <p className="mt-1 whitespace-pre-wrap break-words text-sm text-[var(--text)]">{ask.question}</p>
      </div>
      {ask.proposal && <ProposedTeam ask={ask} />}
      <Options
        ask={ask}
        picked={other !== null ? "other" : null}
        disabled={busy}
        // A proposed team's "Change it" opens the crew map with the team in it; what is saved there is the answer.
        onPick={(option) => (ask.proposal && option === 1 && proposal.change && !changing ? proposal.change(ask) : onAnswer({ id: ask.id, option }))}
        onOther={() => setOther(other === null ? "" : null)}
      />
      {other !== null && (
        <div className="flex flex-col gap-2">
          <OwnWords id={`own-${ask.id}`} value={other} onChange={setOther} disabled={busy} />
          <div>
            <Button size="sm" variant="primary" disabled={!other.trim() || busy} loading={busy} onClick={() => onAnswer({ id: ask.id, text: other.trim() })}>
              Send this answer
            </Button>
          </div>
        </div>
      )}
      <p className={cn("text-xs", muted)}>
        {changing ? "Changing it tells the AI the new answer. It does not undo work already done on the old one." : blocksWords(ask)}
        {!changing && ask.auto_at ? ` If you don't answer by ${new Date(ask.auto_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}, the recommended option is taken; you can change it afterwards.` : ""}
      </p>
      {error && error.id === ask.id && (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {error.text}
        </p>
      )}
      {changing && (
        <div>
          <button type="button" onClick={() => setChanging(false)} className={cn("text-xs font-medium hover:underline", muted)}>
            Keep the answer as it is
          </button>
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ the cue by the message box

/**
 * One slim line by the message box, only while a waiting decision's card is
 * scrolled out of view: how many are waiting, and "Show", which brings the
 * card back. The question and its options are on the card and nowhere else.
 */
export function DecisionCue({ count, onShow }: { count: number; onShow: () => void }) {
  if (count <= 0) return null;
  return (
    <button
      type="button"
      data-testid="decision-cue"
      onClick={onShow}
      className="mb-2 flex w-full items-center gap-2 rounded-full border px-3 py-1.5 text-left text-xs text-[var(--text)] hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D97757]"
      style={{ borderColor: BRAND }}
    >
      <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: BRAND }} />
      <span data-testid="decision-count" className="min-w-0 flex-1 truncate font-semibold">
        {waitingWords(count)}
      </span>
      <span className="shrink-0 font-medium" style={{ color: BRAND }}>
        Show
      </span>
    </button>
  );
}
