import { ArrowUp } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type { RevealByKind } from "@/api/study";
import { Composer } from "@/components/shared/Composer";
import { cn } from "@/utils/cn";

import { Thinking } from "../ui/bits";
import { Md } from "../ui/Md";
import { DictateButton } from "../ui/Voice";
import { CAPSTONE_MAX, WRITTEN_MAX, isReady } from "./answers";
import { Ask, CheckButton, Points, type StepProps } from "./parts";
import { appendDictation } from "./speech";

/* Answers in the learner's own words, typed or spoken, and the student who
   has it wrong. */

const finePointer = () => typeof window !== "undefined" && window.matchMedia?.("(pointer: fine)").matches === true;

export function WordsBox({
  value,
  onChange,
  onSend,
  placeholder,
  max = WRITTEN_MAX,
  ready,
  sending,
  locked,
  canDictate,
  label = "Your answer",
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  placeholder: string;
  max?: number;
  ready: boolean;
  sending: boolean;
  locked: boolean;
  canDictate?: boolean;
  label?: string;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <div className="sx-own">
      <textarea
        ref={area}
        aria-label={label}
        value={value}
        readOnly={locked}
        // A keyboard is already there on a computer; on a phone it would cover the question.
        autoFocus={finePointer()}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value.slice(0, max))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            if (ready && !sending) onSend();
          }
        }}
        data-testid="study-words"
      />
      <div className="flex min-h-[44px] items-center justify-end gap-1.5">
        {value.length > max - 400 && <span className="mr-auto text-sm text-[var(--text-muted)]">{max - value.length} letters left</span>}
        {canDictate && !locked && <DictateButton onText={(spoken) => onChange(appendDictation(value, spoken, max))} />}
        <button type="button" onClick={onSend} disabled={!ready || sending || locked} aria-label="Check my answer" aria-busy={sending || undefined} data-testid="study-check" className="ui-ib !bg-[var(--accent)] !text-[var(--on-accent)] disabled:!bg-[var(--surface-2)] disabled:!text-[var(--text-muted)] disabled:!opacity-100">
          {sending ? <span className="ui-spin" /> : <ArrowUp className="h-5 w-5" aria-hidden />}
        </button>
      </div>
    </div>
  );
}

const metOf = (d: { detail?: Record<string, unknown> } | null | undefined) => ((d?.detail?.met as number[] | undefined) ?? []) as number[];

function Yours({ text }: { text: string }) {
  if (!text) return null;
  return <p className="mb-6 whitespace-pre-wrap rounded-2xl bg-[var(--surface-1)] px-5 py-4 text-[17px]">{text}</p>;
}

function Answered({ reveal, met, owners }: { reveal: RevealByKind["explain_back"]; met: number[]; owners?: string[] }) {
  return (
    <div className="grid gap-6">
      <Points points={reveal.rubric} met={met} owners={owners} />
      {reveal.model_answer_md && (
        <div>
          <p className="sl-from">One good way to say it</p>
          <Md text={reveal.model_answer_md} className="!text-[17px]" />
        </div>
      )}
    </div>
  );
}

export function WordsStep(props: StepProps<"explain_back"> | StepProps<"scenario"> | StepProps<"capstone">) {
  const { step, draft, setDraft, locked, sending, onCheck, canDictate } = props;
  const p = step.public;
  const r = step.reveal;
  const big = step.kind === "capstone";
  const names = "concepts" in p ? new Map(p.concepts.map((c) => [c.id, c.title])) : null;
  const owners = r && "rubric_concepts" in r ? r.rubric_concepts.map((id) => names?.get(id) ?? "") : undefined;
  return (
    <>
      {"title" in p && <p className="sl-from">{p.scope === "final" ? "Everything together" : "This chapter, put together"}</p>}
      {"scenario_md" in p && (
        <div className="sl-read mb-4">
          <Md text={p.scenario_md} />
        </div>
      )}
      <Ask text={"prompt_md" in p ? p.prompt_md : "question_md" in p ? p.question_md : p.title} />
      {"task_md" in p && (
        <div className="sl-read mb-6">
          <Md text={p.task_md} />
        </div>
      )}
      {r ? (
        <>
          <Yours text={draft.text} />
          <Answered reveal={r} met={metOf(step.grade)} owners={owners} />
        </>
      ) : step.self_check ? (
        <>
          <Yours text={draft.text} />
          <Answered reveal={{ rubric: step.self_check.points, model_answer_md: step.self_check.model_answer_md }} met={[]} />
        </>
      ) : (
        <>
          <WordsBox
            value={draft.text}
            onChange={(text) => setDraft({ ...draft, text })}
            onSend={() => onCheck()}
            ready={isReady(step, draft)}
            sending={sending}
            locked={locked}
            canDictate={canDictate}
            max={big ? CAPSTONE_MAX : WRITTEN_MAX}
            placeholder={big ? "Take your time. Use what you've learned, and say why." : "In your own words. Spelling doesn't matter."}
          />
          {sending && (
            <div className="mt-4">
              <Thinking label="Reading what you wrote" />
            </div>
          )}
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------- teach a student

export function TeachStep({ step, locked, sending, onCheck, onTurn, turning, turnError }: StepProps<"teach_student"> & { onTurn: (text: string) => void; turning: boolean; turnError: string | null }) {
  const p = step.public;
  const r = step.reveal;
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const said = step.turns.filter((t) => t.role === "learner").length;
  const left = step.turns_left ?? Math.max(0, p.max_turns - said);
  const last = step.turns[step.turns.length - 1];
  const over = left === 0 || (last?.role === "student" && last.resolved === true);

  useEffect(() => {
    if (step.turns.length || turning) end.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [step.turns.length, turning]);
  // Their reply came: the box is empty again. It keeps the words while a send fails.
  const was = useRef(step.turns.length);
  useEffect(() => {
    if (step.turns.length > was.current) setText("");
    was.current = step.turns.length;
  }, [step.turns.length]);

  return (
    <>
      <Ask text={`${p.student_name} has the wrong idea. Can you put it right?`} />
      <div className="grid gap-3" role="log" aria-label={`You and ${p.student_name}`}>
        <Bubble who={p.student_name}>
          <Md text={p.opening_md} />
        </Bubble>
        {step.turns.map((t, i) => (
          <Bubble key={i} who={t.role === "learner" ? undefined : p.student_name}>
            {t.role === "learner" ? <p className="whitespace-pre-wrap">{t.text}</p> : <Md text={t.text} />}
          </Bubble>
        ))}
        {turning && <Thinking label={`${p.student_name} is thinking`} />}
        <div ref={end} />
      </div>
      {turnError && (
        <p role="alert" className="mt-3 text-[15px] text-[var(--text-muted)]">
          {turnError}
        </p>
      )}
      {!r && !over && (
        <div className="mt-5">
          <Composer value={text} onChange={(v) => setText(v.slice(0, 2000))} onSend={() => !turning && !locked && onTurn(text.trim())} busy={turning} lines label={`Explain it to ${p.student_name}`} />
          <p className="mt-2 px-2 text-sm text-[var(--text-muted)]">
            {left === 1 ? "One more go." : `You have ${left} goes.`}
          </p>
        </div>
      )}
      {!r && said > 0 && <CheckButton ready={!locked && !turning} sending={sending} onClick={() => onCheck()} label={over ? "How did I do?" : "I'm done"} />}
      {r && (
        <div className="mt-6">
          {r.misconception && <p className="mb-5 text-[17px]">What {p.student_name} had wrong: {r.misconception}</p>}
          <Answered reveal={r} met={metOf(step.grade)} />
        </div>
      )}
    </>
  );
}

function Bubble({ children, who }: { children: ReactNode; who?: string }) {
  return (
    <div className={cn("study-in grid gap-0.5", who ? "justify-items-start" : "justify-items-end")}>
      <span className="px-1 text-sm text-[var(--text-muted)]">{who ?? "You"}</span>
      <div className={cn("max-w-[88%] rounded-[20px] px-4 py-2.5 text-[17px]", who ? "rounded-bl-md border border-[var(--border)] bg-[var(--surface)]" : "rounded-br-md bg-[var(--surface-2)]")}>{children}</div>
    </div>
  );
}
