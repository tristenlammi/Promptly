import { useRef } from "react";

import type { Opt, WStep } from "@/api/study";

import { Md } from "../ui/Md";
import { isReady } from "./answers";
import { Ask, CheckButton, type StepProps } from "./parts";

/* Tapping the answer: choices, a prediction, the line that's wrong, and a
   worked example with gaps. A tap is the answer; there is no button after it. */

function Options({
  options,
  label,
  picked,
  sending,
  locked,
  not = [],
  fresh,
  yes,
  onPick,
  long,
}: {
  options: Opt[];
  label: string;
  picked: string | null | undefined;
  sending?: boolean;
  locked: boolean;
  /** Tried already, and not it. */
  not?: string[];
  /** The one just tried: it shakes its head. */
  fresh?: boolean;
  yes?: string;
  onPick: (id: string) => void;
  long?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const keys = (e: React.KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const all = [...(box.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    all[(i + step + all.length) % all.length]?.focus();
  };
  return (
    <div ref={box} role="group" aria-label={label} onKeyDown={keys} className="sc-opts" data-long={long || options.some((o) => o.text.length > 14) ? "" : undefined}>
      {options.map((o) => {
        const right = yes === o.id;
        const out = not.includes(o.id) || (!!yes && picked === o.id && !right);
        return (
          <button
            key={o.id}
            type="button"
            className="sc-opt"
            data-testid="study-option"
            data-no={out ? (fresh ? "now" : "") : undefined}
            data-yes={right ? "" : undefined}
            data-wait={sending && picked === o.id ? "" : undefined}
            disabled={locked || out}
            aria-busy={(sending && picked === o.id) || undefined}
            onClick={() => onPick(o.id)}
          >
            <Md text={o.text} line />
            {right && <span className="sr-only"> (the right answer)</span>}
            {out && <span className="sr-only"> (not this one)</span>}
          </button>
        );
      })}
    </div>
  );
}

const tried = (p: StepProps) => (p.missed?.kept?.not ?? []) as string[];

export function ChoiceStep(props: StepProps<"mcq"> | StepProps<"predict">) {
  const { step, draft, locked, sending, onCheck, missed } = props;
  const p = step.public;
  const setup = "setup_md" in p ? p.setup_md : "";
  return (
    <>
      {setup && (
        <div className="sl-read mb-4">
          <Md text={setup} />
        </div>
      )}
      <Ask text={p.question_md} />
      <Options
        label="Choices"
        options={p.options}
        picked={draft.optionId}
        locked={locked}
        sending={sending}
        not={tried(props as StepProps)}
        fresh={!!missed && step.status === "pending"}
        yes={step.reveal?.correct_id}
        onPick={(id) => onCheck({ ...draft, optionId: id })}
      />
    </>
  );
}

export function SpotStep(props: StepProps<"spot_error">) {
  const { step, draft, locked, sending, onCheck, missed } = props;
  const p = step.public;
  const r = step.reveal;
  return (
    <>
      <Ask text={p.intro_md} how={r ? undefined : "One line isn't right. Tap it."} />
      <Options long label="Lines" options={p.lines} picked={draft.lineId} locked={locked} sending={sending} not={tried(props as unknown as StepProps)} fresh={!!missed && step.status === "pending"} yes={r?.error_id} onPick={(id) => onCheck({ ...draft, lineId: id })} />
      {r?.correction && (
        <div className="study-in mt-4 text-[17px]">
          <p className="sl-from">Put right</p>
          <Md text={r.correction} />
        </div>
      )}
    </>
  );
}

export function WorkedStep({ step, draft, setDraft, locked, sending, onCheck, missed }: StepProps<"worked_example">) {
  const p = step.public;
  const r = step.reveal;
  // One gap at a time: what comes after it waits.
  const first = p.steps.findIndex((s: WStep) => s.blank && !draft.blanks[s.id]);
  const shown = r || first < 0 ? p.steps : p.steps.slice(0, first + 1);
  return (
    <>
      <Ask text={p.problem_md} />
      <ol className="grid gap-5">
        {shown.map((s: WStep, i) => (
          <li key={s.id} className="study-in grid grid-cols-[28px_minmax(0,1fr)] gap-2">
            <span aria-hidden className="pt-0.5 font-semibold tabular-nums text-[var(--text-muted)]">
              {i + 1}
            </span>
            <div className="grid gap-3 text-[17px]">
              <Md text={s.text_md} />
              {s.blank && (
                <Options
                  label={`Step ${i + 1}`}
                  options={s.options}
                  picked={draft.blanks[s.id]}
                  locked={locked || !!missed?.kept?.blanks?.includes(s.id)}
                  yes={r?.blanks[s.id] ?? (draft.blanks[s.id] || undefined)}
                  onPick={(id) => setDraft({ ...draft, blanks: { ...draft.blanks, [s.id]: id } })}
                />
              )}
            </div>
          </li>
        ))}
      </ol>
      {!r && first < 0 && <CheckButton ready={isReady(step, draft)} sending={sending} onClick={() => onCheck()} />}
    </>
  );
}
