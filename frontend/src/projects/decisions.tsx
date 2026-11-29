import { Check, ChevronLeft, ChevronRight, CircleHelp } from "lucide-react";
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
 * with the choice. ``DecisionBar`` is pinned above the message box while any
 * decision is open, so it never scrolls away under the work going on: it
 * steps through the open ones like a short form and sends the answers
 * together.
 *
 * Titles, questions and options are the AI's words: drawn as plain text.
 */

const card = "rounded-card border border-[var(--border)] bg-[var(--surface)]";
const muted = "text-[var(--text-muted)]";
/** The brand's terracotta, for the one thing to press. */
export const BRAND = "#D97757";

/** What the owner has picked for a decision but not sent yet. */
export type Draft = { option: number } | { text: string };

export function draftAnswer(id: string, d: Draft): AskAnswer {
  return "option" in d ? { id, option: d.option } : { id, text: d.text.trim() };
}

export function draftReady(d: Draft | undefined): d is Draft {
  return !!d && ("option" in d || d.text.trim().length > 0);
}

/** The choice of an answered decision, in a few words. */
export function answerWords(ask: Ask): string {
  const a = ask.answer;
  if (!a) return ask.status === "cancelled" ? "No longer needed: the work it was asked for was stopped" : "Waiting for your answer";
  if (a.by === "default") return `${a.text} · chosen for you${a.minutes ? ` after ${a.minutes} minute${a.minutes === 1 ? "" : "s"} with no answer` : ""}`;
  return a.changed ? `${a.text} · you changed this` : a.text;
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
  compact,
}: {
  /** Side by side on a wide screen (the bar above the message box, which should stay low). */
  compact?: boolean;
  ask: Ask;
  /** The option chosen so far (an index), or "other" while the text box is open. */
  picked: number | "other" | null;
  disabled?: boolean;
  onPick: (option: number) => void;
  onOther?: () => void;
}) {
  return (
    <div className={cn("gap-2", compact ? "grid grid-cols-1 sm:grid-cols-2" : "flex flex-col")} role="group" aria-label={`Options for ${ask.title}`}>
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

export function DecisionCard({ ask, busy, onAnswer }: { ask: Ask; busy?: boolean; onAnswer: (answer: AskAnswer) => void }) {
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
      <div data-testid="decision-card" data-status={ask.status} className={cn(card, "flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2")}>
        <Check className={cn("h-3.5 w-3.5 shrink-0", ask.status === "answered" ? "text-[var(--success)]" : muted)} aria-hidden />
        <span className={cn("text-xs font-semibold", muted)}>Decision {ask.n}</span>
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
    <section data-testid="decision-card" data-status={changing ? "changing" : "open"} aria-label={`Decision ${ask.n}: ${ask.title}`} className={cn(card, "flex flex-col gap-3 p-4")} style={{ borderLeft: `3px solid ${BRAND}` }}>
      <div>
        <p className={cn("flex items-center gap-1.5 text-xs font-medium", muted)}>
          <CircleHelp className="h-3.5 w-3.5" aria-hidden /> Decision {ask.n} · {changing ? "change your answer" : "your call"}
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

// ------------------------------------------------------------------ the bar above the message box

/**
 * Pinned above the message box whenever decisions are open. One decision at
 * a time, next and previous to step through them, and one button that sends
 * every answer chosen so far.
 */
export function DecisionBar({ asks, busy, error, onAnswer }: { asks: Ask[]; busy?: boolean; error?: string | null; onAnswer: (answers: AskAnswer[]) => void }) {
  const open = asks.filter((a) => a.status === "open");
  const [at, setAt] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [shown, setShown] = useState(true);
  const ids = open.map((a) => a.id).join(",");
  // A decision that was answered (here, on another device, or by the timeout) leaves the form.
  useEffect(() => {
    setAt((i) => Math.min(i, Math.max(0, open.length - 1)));
    // ...and its draft with it: only the open ones' drafts are kept.
    const still = new Set(ids ? ids.split(",") : []);
    setDrafts((all) => {
      const gone = Object.keys(all).filter((id) => !still.has(id));
      if (!gone.length) return all;
      const next = { ...all };
      for (const id of gone) delete next[id];
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
  if (open.length === 0) return null;
  const i = Math.min(at, open.length - 1);
  const ask = open[i];
  const draft = drafts[ask.id];
  const ready = open.filter((a) => draftReady(drafts[a.id]));
  const set = (d: Draft | undefined) =>
    setDrafts((all) => {
      const next = { ...all };
      if (d) next[ask.id] = d;
      else delete next[ask.id];
      return next;
    });
  const pick = (option: number) => {
    set({ option });
    // On to the next one that has no answer yet.
    const next = open.findIndex((a, k) => k !== i && !draftReady(drafts[a.id]));
    if (next >= 0) setAt(next);
  };
  const send = () => onAnswer(ready.map((a) => draftAnswer(a.id, drafts[a.id])));
  const all = ready.length === open.length;
  const label = open.length === 1 ? "Send answer" : all ? "Answer all" : ready.length ? `Send ${ready.length} of ${open.length} answers` : "Answer all";
  return (
    <section data-testid="decision-bar" aria-label="Decisions waiting for you" className={cn(card, "mb-2 overflow-hidden")} style={{ borderColor: BRAND }}>
      <div className="flex items-center gap-2 px-3 py-2" style={{ backgroundColor: `${BRAND}1A` }}>
        <button type="button" onClick={() => setShown(!shown)} aria-expanded={shown} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <span aria-hidden className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 text-[11px] font-bold text-white" style={{ backgroundColor: BRAND }}>
            {open.length}
          </span>
          <span data-testid="decision-count" className="truncate text-sm font-semibold text-[var(--text)]">
            {waitingWords(open.length)}
          </span>
          {!shown && <span className={cn("truncate text-xs", muted)}>{ask.title}</span>}
        </button>
        {open.length > 1 && (
          <span className="flex shrink-0 items-center gap-1">
            <button type="button" aria-label="Previous decision" disabled={i === 0} onClick={() => setAt(i - 1)} className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--text)] hover:bg-[var(--hover)] disabled:opacity-40">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span data-testid="decision-step" className={cn("text-xs tabular-nums", muted)}>
              {i + 1} of {open.length}
            </span>
            <button type="button" aria-label="Next decision" disabled={i === open.length - 1} onClick={() => setAt(i + 1)} className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--text)] hover:bg-[var(--hover)] disabled:opacity-40">
              <ChevronRight className="h-4 w-4" />
            </button>
          </span>
        )}
      </div>
      {shown && (
        <div className="flex max-h-[45vh] flex-col gap-2.5 overflow-y-auto px-3 py-3">
          <div>
            <p data-testid="decision-title" className="break-words text-sm font-semibold text-[var(--text)]">
              {ask.title}
            </p>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-[var(--text)]">{ask.question}</p>
          </div>
          <Options
            compact
            ask={ask}
            picked={draft ? ("option" in draft ? draft.option : "other") : null}
            disabled={busy}
            onPick={pick}
            onOther={() => set(draft && "text" in draft ? undefined : { text: "" })}
          />
          {draft && "text" in draft && <OwnWords id={`bar-own-${ask.id}`} value={draft.text} onChange={(text) => set({ text })} disabled={busy} />}
          <p className={cn("text-xs", muted)}>{blocksWords(ask)}</p>
          {error && (
            <p role="alert" className="text-sm text-[var(--danger)]">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" data-testid="decision-send" disabled={ready.length === 0 || busy} loading={busy} onClick={send}>
              {label}
            </Button>
            {open.length > 1 && (
              <span className={cn("text-xs", muted)}>
                {ready.length} of {open.length} chosen
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
