import { Check, CircleHelp } from "lucide-react";
import type { ReactNode } from "react";

import type { Step, StepKind, Try } from "@/api/study";
import { Button } from "@/components/shared/Button";

import { Md } from "../ui/Md";
import type { Draft } from "./answers";

/* What every kind of step is made of. */

export interface StepProps<K extends StepKind = StepKind> {
  step: Step<K>;
  draft: Draft;
  setDraft: (d: Draft) => void;
  /** Answered, or being sent: nothing can be changed. */
  locked: boolean;
  /** The answer is on its way or being read. */
  sending: boolean;
  /** Send what is in the draft, or this in its place. */
  onCheck: (d?: Draft) => void;
  /** Their first go, when it wasn't right yet. */
  missed: Try | null;
  /** A written answer can be spoken (this server and browser can do it). */
  canDictate?: boolean;
}

/** The question, as large as its length lets it be. */
export function Ask({ text, how, id }: { text: string; how?: ReactNode; id?: string }) {
  return (
    <>
      <div className="sl-ask" id={id} data-long={text.length > 170 || undefined}>
        <Md text={text} />
      </div>
      {how && <p className="sl-how">{how}</p>}
    </>
  );
}

/** The one button under a step that needs one. */
export function CheckButton({ ready, sending, onClick, label = "Check" }: { ready: boolean; sending: boolean; onClick: () => void; label?: string }) {
  return (
    <div className="mt-6 flex justify-center">
      <Button variant="primary" size="lg" disabled={!ready} loading={sending} onClick={onClick} className="w-full sm:w-auto sm:min-w-[200px]" data-testid="study-check">
        {label}
      </Button>
    </div>
  );
}

/** Points of a good answer: a tick for what was there, a quiet mark for what wasn't. */
export function Points({ points, met, owners }: { points: string[]; met: number[]; owners?: string[] }) {
  if (!points.length) return null;
  return (
    <ul className="sx-points">
      {points.map((x, i) => {
        const there = met.includes(i);
        return (
          <li key={i} data-miss={there ? undefined : ""}>
            {there ? <Check aria-hidden /> : <CircleHelp aria-hidden />}
            <span>
              {x}
              <span className="sr-only">{there ? " (you said this)" : " (not in your answer yet)"}</span>
              {owners?.[i] && <span className="block text-sm text-[var(--text-muted)]">{owners[i]}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
