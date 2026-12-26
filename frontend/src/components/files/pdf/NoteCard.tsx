import { useEffect, useRef, useState } from "react";
import { Send, Trash2 } from "lucide-react";

import type { Mark } from "./model";

const day = (when?: string | null) => {
  const d = when ? new Date(when) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
};

/** A sticky note: what it says, the answers to it, and room for one more. */
export function NoteCard({ note, me, readOnly, onChange, onDelete, onSettle, style }: {
  note: Mark;
  me: string;
  readOnly: boolean;
  onChange: (c: Partial<Mark>, tag?: string) => void;
  onDelete: () => void;
  onSettle: () => void;
  style: React.CSSProperties;
}) {
  const [answer, setAnswer] = useState("");
  const area = useRef<HTMLTextAreaElement | null>(null);
  const mine = !note.author || note.author === me;
  const empty = !note.text;
  useEffect(() => {
    if (empty) area.current?.focus({ preventScroll: true });
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const send = () => {
    const text = answer.trim();
    if (!text) return;
    onChange({ replies: [...(note.replies ?? []), { author: me, text, when: new Date().toISOString() }] });
    setAnswer("");
  };
  return (
    <div className="pdf-note" data-typing="" role="dialog" aria-label="Note" style={style}>
      <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
        <b className="font-medium text-[var(--text)]">{note.author || me}</b>
        <span className="flex-1">{day(note.when)}</span>
        {!readOnly && (
          <button type="button" aria-label="Delete note" title="Delete note" className="rounded p-1 hover:bg-[var(--hover)] hover:text-[var(--danger)]" onClick={onDelete}>
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {mine && !readOnly ? (
        <textarea ref={area} value={note.text ?? ""} rows={2} maxLength={20000} aria-label="Note" placeholder="Write a note" className="pdf-note-text" onChange={(e) => onChange({ text: e.target.value }, `note-${note.id}`)} onBlur={onSettle} />
      ) : (
        <p className="whitespace-pre-wrap break-words py-1 text-sm">{note.text}</p>
      )}
      {(note.replies ?? []).map((r, i) => (
        <div key={i} className="border-t border-[var(--border)] py-1.5">
          <p className="text-xs text-[var(--text-muted)]"><b className="font-medium text-[var(--text)]">{r.author || "Someone"}</b> {day(r.when)}</p>
          <p className="whitespace-pre-wrap break-words text-sm">{r.text}</p>
        </div>
      ))}
      {!readOnly && !empty && (
        <form className="mt-1 flex items-end gap-1 border-t border-[var(--border)] pt-1.5" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <textarea
            value={answer}
            rows={1}
            maxLength={20000}
            aria-label="Reply"
            placeholder="Reply"
            className="pdf-note-text flex-1"
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <button type="submit" disabled={!answer.trim()} aria-label="Send the reply" className="rounded-md p-1.5 text-[var(--accent)] disabled:opacity-30">
            <Send className="h-4 w-4" />
          </button>
        </form>
      )}
    </div>
  );
}
