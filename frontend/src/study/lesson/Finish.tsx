import { NotebookPen } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { studyApi, studyError, type Session } from "@/api/study";
import { Button } from "@/components/shared/Button";
import { Segmented } from "@/components/shared/Segmented";
import { toast } from "@/store/toastStore";

import { backOn, canWords } from "./says";

/* What the lesson came to, in what they can do now. */

type Pace = "slower" | "right" | "faster";

export function Finish({ session, onDone, onMore, starting }: { session: Session; onDone: () => void; /** Undefined where there is no next lesson to offer (questions from several courses). */ onMore?: () => void; starting: boolean }) {
  const s = session.summary;
  const [pace, setPace] = useState<Pace | "">("");
  const [kept, setKept] = useState<string | null>(null);
  const [keeping, setKeeping] = useState(false);
  const learned = s?.mastered ?? [];
  const can = (s?.can ?? []).map(canWords).filter(Boolean);
  const worked = s?.worked_on ?? [];
  const lesson = session.kind !== "review";
  const did = (s?.steps ?? 0) + (s?.reviewed ?? 0) > 0;

  const title = s?.subject_complete
    ? "You've learned the whole course."
    : can[0] || (learned.length ? `You've got it: ${learned[0]}.` : !did ? "Nothing to do here right now." : worked.length && lesson ? "Good work." : "Done for today.");
  const lines: string[] = [];
  if (can.length > 1) lines.push(can.slice(1).join(" "));
  if (s?.back_at && learned.length) lines.push(`It comes back ${backOn(s.back_at)}, as one quick question.`);
  else if (lesson && worked.length && did) lines.push(`Your place is kept. Next time carries on with "${s?.next || worked[0]}".`);
  if (s?.reopened?.length) lines.push(`${s.reopened.join(" and ")} had slipped a little. ${s.reopened.length === 1 ? "It gets" : "They get"} a short lesson again.`);
  else if (!lesson && s?.reviewed) lines.push(s.remembered === s.reviewed ? "You still know all of it." : `You still knew ${s.remembered} of ${s.reviewed}. The others come back soon.`);

  const say = (v: Pace) => {
    setPace(v);
    void studyApi.patch(session.subject_id, { pace: v }).catch((e) => toast.error(studyError(e).message));
  };
  const keep = async () => {
    setKeeping(true);
    try {
      setKept((await studyApi.keep(session.id)).note_id);
    } catch (e) {
      toast.error(studyError(e).message);
    } finally {
      setKeeping(false);
    }
  };
  return (
    <div className="sl-stage">
      <div className="sz" data-testid="study-finish">
        {did && (
          <span className="sz-tick" aria-hidden>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="study-tick">
              <path d="M20 6 9 17l-5-5" />
            </svg>
          </span>
        )}
        <h2 tabIndex={-1} className="outline-none">
          {title}
        </h2>
        {lines.length > 0 && (
          <div className="grid gap-1.5 text-[17px] text-[var(--text-muted)]">
            {lines.map((l) => (
              <p key={l}>{l}</p>
            ))}
          </div>
        )}
        {lesson && did && (
          <div className="grid w-full max-w-[360px] gap-2.5">
            <p className="font-semibold">How was the pace?</p>
            <Segmented<Pace | "">
              className="w-full"
              label="How was the pace?"
              value={pace}
              onChange={(v) => v && say(v)}
              options={[
                { value: "slower", label: "Slower" },
                { value: "right", label: "Just right" },
                { value: "faster", label: "Faster" },
              ]}
            />
            {(pace === "slower" || pace === "faster") && (
              <p className="study-in text-[15px] text-[var(--text-muted)]" role="status">
                {pace === "slower" ? "Smaller steps from now on." : "Fewer easy ones from now on."}
              </p>
            )}
          </div>
        )}
        <div className="grid w-full max-w-[360px] gap-2">
          <Button variant="primary" size="lg" block onClick={onDone} data-testid="study-done">
            Done
          </Button>
          {onMore && s?.next && (
            <Button size="lg" block onClick={onMore} loading={starting} className="!h-auto min-h-[48px] whitespace-normal py-2">
              One more: {s.next}
            </Button>
          )}
          {lesson && did && (learned.length > 0 || worked.length > 0) &&
            (kept ? (
              <Link to={`/notes/n/${kept}`} className="ui-btn" data-variant="ghost" data-size="lg" data-block="">
                Kept. Open it in Notes
              </Link>
            ) : (
              <Button variant="ghost" size="lg" block onClick={() => void keep()} loading={keeping} leftIcon={<NotebookPen className="h-[18px] w-[18px]" />}>
                Keep it as a page in Notes
              </Button>
            ))}
        </div>
      </div>
    </div>
  );
}
