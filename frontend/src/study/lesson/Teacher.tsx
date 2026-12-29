import { X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { studyError } from "@/api/study";
import { Composer } from "@/components/shared/Composer";
import { IconButton } from "@/components/shared/IconButton";

import { Thinking } from "../ui/bits";
import { Md } from "../ui/Md";
import { DictateButton } from "../ui/Voice";

export interface Said {
  role: "learner" | "teacher";
  text: string;
}

/* The teacher behind the button: ask anything about what's on the screen, or
   change it. A column on a computer, a sheet from below on a phone. */

export function Teacher<A extends Said>({
  asks,
  onAsk,
  offer,
  onClose,
  note,
  canSpeak,
  chips,
  foot,
}: {
  asks: A[];
  /** Throws when it couldn't be answered: the words stay in the box. */
  onAsk: (question: string) => Promise<void>;
  /** Something the newest answer offers to do. */
  offer?: (a: A) => ReactNode;
  onClose: () => void;
  /** Something just said about the lesson itself. */
  note?: string | null;
  canSpeak: boolean;
  chips?: ReactNode;
  foot?: ReactNode;
}) {
  const [text, setText] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<{ focus: () => void }>(null);
  const talk = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (window.matchMedia?.("(pointer: fine)").matches) box.current?.focus();
  }, []);
  useEffect(() => {
    const el = talk.current;
    if (el) el.scrollTo?.({ top: el.scrollHeight, behavior: "smooth" });
  }, [asks.length, asked, note, error]);

  const send = async () => {
    const q = text.trim();
    if (!q || asked) return;
    setAsked(q);
    setText("");
    setError(null);
    try {
      await onAsk(q);
    } catch (e) {
      setError(studyError(e).message);
      setText(q);
    } finally {
      setAsked(null);
    }
  };
  return (
    <aside className="sl-panel" role="dialog" aria-label="Your teacher" data-testid="study-teacher">
      <div className="flex items-center justify-between py-2 pl-5 pr-2">
        <h2 className="font-semibold">Your teacher</h2>
        <IconButton label="Close" icon={X} onClick={onClose} />
      </div>
      <div ref={talk} className="sl-talk" aria-live="polite">
        {!asks.length && !asked && !note && <p className="text-[var(--text-muted)]">Ask anything. Your place is kept.</p>}
        {asks.map((a, i) =>
          a.role === "learner" ? (
            <p key={i} className="sl-you">
              {a.text}
            </p>
          ) : (
            <div key={i} className="grid justify-items-start gap-2.5">
              <Md text={a.text} />
              {i === asks.length - 1 && offer?.(a)}
            </div>
          )
        )}
        {asked && <p className="sl-you">{asked}</p>}
        {asked && <Thinking />}
        {note && <p className="study-in">{note}</p>}
        {error && (
          <p role="alert" className="text-[var(--text-muted)]">
            {error}
          </p>
        )}
      </div>
      {chips && <div className="flex flex-wrap gap-2 px-4 pb-3">{chips}</div>}
      <div className="px-3 pb-3">
        <Composer
          ref={box}
          value={text}
          onChange={(v) => setText(v.slice(0, 2000))}
          onSend={() => void send()}
          busy={!!asked}
          label="Ask your teacher"
          placeholder="Ask about this"
          after={canSpeak ? <DictateButton onText={(t) => setText((x) => (x ? `${x} ${t}` : t))} /> : undefined}
        />
      </div>
      {foot && <div className="border-t border-[var(--border)] px-2 py-1">{foot}</div>}
    </aside>
  );
}
