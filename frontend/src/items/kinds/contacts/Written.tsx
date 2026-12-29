import { Check, Gift, Lightbulb, MapPin, MessageCircle, NotebookText, Plus, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { TextArea } from "@/components/shared/Field";
import { todayISO, uid } from "@/items/ui";
import { toast } from "@/store/toastStore";

import type { Book } from "./book";
import { shortName, written, WRITTEN_IN, type Written } from "./model";
import type { Contact, Note } from "./types";

/*
 * What you wrote about someone, in one short list with one box. The icon
 * says what it is: something to know, to ask next time, a gift idea. The
 * icon of the last two ticks it off.
 */

type Kind = keyof typeof WRITTEN_IN;

const KINDS: { kind: Kind; label: string; icon: LucideIcon; done: string }[] = [
  { kind: "remember", label: "Remember", icon: Lightbulb, done: "" },
  { kind: "ask", label: "Ask next time", icon: MessageCircle, done: "Asked" },
  { kind: "gift", label: "Gift idea", icon: Gift, done: "Given" },
];
export const WRITTEN_ICON: Record<Written["kind"], LucideIcon> = { remember: Lightbulb, ask: MessageCircle, gift: Gift, met: MapPin, note: NotebookText };
const MAX = 100;

export function WrittenList({ book, c, onEditMet }: { book: Book; c: Contact; onEditMet: () => void }) {
  const can = book.item.canEdit;
  const [text, setText] = useState("");
  const [kind, setKind] = useState<Kind>("remember");
  const [showDone, setShowDone] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const name = shortName(c);
  const all = written(c);
  const open = all.filter((w) => !w.done);
  const done = all.filter((w) => w.done);

  const add = () => {
    const t = text.trim();
    if (!t) return box.current?.focus();
    const key = WRITTEN_IN[kind];
    if (c[key].length >= MAX) return void toast.error("That's a lot about one person. Remove something first.");
    const note: Note = { id: uid(key[0]), text: t.slice(0, 500), done: false, added: todayISO() };
    book.edit(c, (x) => {
      if (!x[key].some((n) => n.id === note.id)) x[key].push({ ...note });
    });
    setText("");
    box.current?.focus();
  };

  const remove = (w: Written) => {
    if (w.kind === "note") {
      const was = c.notes;
      book.edit(c, (x) => void (x.notes = ""));
      return said(() => book.edit(c, (x) => void (x.notes = [was, x.notes].filter(Boolean).join("\n\n"))));
    }
    if (w.kind === "met") {
      const { met_how, met_where, met_date } = c;
      book.edit(c, (x) => void Object.assign(x, { met_how: "", met_where: "", met_date: null }));
      return said(() => book.edit(c, (x) => void Object.assign(x, { met_how, met_where, met_date })));
    }
    const key = WRITTEN_IN[w.kind];
    const at = c[key].findIndex((n) => n.id === w.id);
    const was = c[key][at];
    if (!was) return;
    book.edit(c, (x) => void (x[key] = x[key].filter((n) => n.id !== w.id)));
    said(() =>
      book.edit(c, (x) => {
        if (!x[key].some((n) => n.id === was.id)) x[key].splice(Math.min(at, x[key].length), 0, { ...was });
      }),
    );
  };
  const said = (undo: () => void) => void toast.success("Removed", { action: { label: "Undo", onClick: undo } });

  const tick = (w: Written) => {
    const key = w.kind === "ask" || w.kind === "gift" ? WRITTEN_IN[w.kind] : null;
    if (!key) return;
    const to = !w.done;
    const set = (v: boolean) => book.edit(c, (x) => void x[key].forEach((n) => n.id === w.id && (n.done = v)));
    set(to);
    if (to) toast.success(w.kind === "ask" ? "Asked" : "Given", { action: { label: "Undo", onClick: () => set(false) } });
  };

  const save = (w: Written, next: string) => {
    setEditing(null);
    const t = next.trim();
    if (t === w.text) return;
    if (!t) return remove(w);
    if (w.kind === "note") return book.edit(c, (x) => void (x.notes = t.slice(0, 20_000)));
    if (w.kind === "met") return;
    const key = WRITTEN_IN[w.kind];
    book.edit(c, (x) => void x[key].forEach((n) => n.id === w.id && (n.text = t.slice(0, 500))));
  };

  const row = (w: Written) => {
    const Icon = WRITTEN_ICON[w.kind];
    const ticks = can && (w.kind === "ask" || w.kind === "gift");
    const says = KINDS.find((k) => k.kind === w.kind)?.done;
    return (
      <li key={`${w.kind}${w.id}`} className="ct-rm" data-done={w.done || undefined}>
        {ticks ? (
          <button type="button" role="checkbox" aria-checked={w.done} aria-label={`${says}: ${w.text}`} title={w.done ? `Not ${says?.toLowerCase()} yet` : says} onClick={() => tick(w)}>
            {w.done ? <Check className="h-5 w-5" /> : <Icon className="h-5 w-5" />}
          </button>
        ) : (
          <span aria-hidden>
            <Icon className="h-5 w-5" />
          </span>
        )}
        {editing === w.id ? (
          <EditText text={w.text} long={w.kind === "note"} onDone={(t) => save(w, t)} onCancel={() => setEditing(null)} />
        ) : can ? (
          <button type="button" className="ct-rm-text" onClick={() => (w.kind === "met" ? onEditMet() : setEditing(w.id))} title="Change">
            {w.text}
          </button>
        ) : (
          <span className="ct-rm-text">{w.text}</span>
        )}
        {can && editing !== w.id && (
          <button type="button" className="ct-x" aria-label={`Remove ${w.text.slice(0, 80)}`} onClick={() => remove(w)}>
            <X className="h-[17px] w-[17px]" />
          </button>
        )}
      </li>
    );
  };

  return (
    <>
      {open.length > 0 ? <ul>{open.map(row)}</ul> : !can && <p className="ct-small">Nothing written yet.</p>}
      {can && (
        <form
          className="ct-add"
          data-has={text ? "" : undefined}
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input ref={box} value={text} onChange={(e) => setText(e.target.value)} aria-label={`Add something about ${name}`} placeholder={`Add something about ${name}`} autoComplete="off" maxLength={500} />
          <button type="submit" className="ct-add-go" aria-label="Add">
            <Plus className="h-5 w-5" />
          </button>
          <div className="ct-kinds" role="radiogroup" aria-label="What it is">
            {KINDS.map((k) => (
              <button
                key={k.kind}
                type="button"
                role="radio"
                aria-checked={kind === k.kind}
                className="ct-kind"
                // The box keeps the keyboard: on a phone it would close.
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => {
                  setKind(k.kind);
                  box.current?.focus();
                }}
              >
                <k.icon className="h-4 w-4" aria-hidden /> {k.label}
              </button>
            ))}
          </div>
        </form>
      )}
      {done.length > 0 && (
        <>
          <button type="button" className="ct-small mt-2 min-h-[44px]" aria-expanded={showDone} onClick={() => setShowDone((s) => !s)}>
            {showDone ? "Hide what's done" : `Show ${done.length} done`}
          </button>
          {showDone && <ul>{done.map(row)}</ul>}
        </>
      )}
    </>
  );
}

function EditText({ text, long, onDone, onCancel }: { text: string; long: boolean; onDone: (t: string) => void; onCancel: () => void }) {
  const [v, setV] = useState(text);
  const el = useRef<HTMLTextAreaElement>(null);
  const over = useRef(false);
  useEffect(() => {
    el.current?.focus();
    el.current?.setSelectionRange(text.length, text.length);
  }, [text]);
  return (
    <TextArea
      ref={el}
      aria-label="Change what you wrote"
      value={v}
      rows={long ? 5 : 2}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => over.current || onDone(v)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          over.current = true;
          onCancel();
        } else if (e.key === "Enter" && !e.shiftKey && (!long || e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
    />
  );
}
