import { AlarmClock, ArrowUp, ListChecks, Mic, Pencil, Search, ShoppingBasket } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

import type { PhotoItem } from "@/api/photos";
import { IconButton } from "@/components/shared/IconButton";
import { useBesidePage } from "@/hooks/useIsMobile";
import { toast } from "@/store/toastStore";
import { cn } from "@/utils/cn";

import { closeDraft, newDraft, notesActions, toShopping } from "../store";
import { textDoc, uuid, type Note, type NoteLabel } from "../types";
import { offersFor, type Offer } from "../when";
import { AddImageButton } from "./AddImage";
import { reminderLabel } from "./Reminder";

/**
 * The one line to write anything, always on the page. Enter keeps it as a
 * note. When it reads like something else, that is offered as a button:
 * "Oat milk and limes" to Shopping, "call the vet Thursday 3pm" as a
 * reminder. Nothing goes there without a tap.
 */
export function WriteLine({
  phone,
  label,
  onNew,
  onFiles,
  onPhotos,
  onAsk,
  onSaved,
}: {
  phone: boolean;
  /** In a drawer: what is written there starts with its label. */
  label?: NoteLabel | null;
  onNew: (kind: "text" | "list" | "voice", words: string) => void;
  onFiles: (files: File[]) => void;
  onPhotos: (photos: PhotoItem[]) => void;
  onAsk: (question: string) => void;
  /** A note or a thing came on the board. */
  onSaved: (id: string) => void;
}) {
  const [text, setText] = useState("");
  const beside = useBesidePage((s) => s.width > 0);
  const field = useRef<HTMLTextAreaElement>(null);
  const offers = useMemo(() => offersFor(text), [text]);
  const start = label ? { labels: [label] } : {};

  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text, phone]);

  const done = (id: string) => {
    setText("");
    onSaved(id);
    if (!phone) field.current?.focus();
  };
  const keep = (opts: Partial<Note>, kind: "text" | "list" = "text") => {
    const id = newDraft(kind, { ...start, ...opts });
    closeDraft(id);
    return id;
  };
  const save = () => {
    const t = text.trim();
    if (!t) return onNew("text", "");
    done(keep({ body_doc: textDoc(t), body_text: t }));
  };
  const take = (o: Offer) => {
    if (o.kind === "ask") {
      setText("");
      return onAsk(o.question);
    }
    if (o.kind === "shopping") {
      const { id, added, already } = toShopping(o.items);
      done(id);
      const n = added.length;
      toast.success(n ? `${n === 1 ? o.items.find((i) => !already.includes(i)) : `${n} things`} added to Shopping` : "Already on your shopping list", n ? { action: { label: "Undo", onClick: () => void notesActions.takeOff(id, added) } } : undefined);
      return;
    }
    if (o.kind === "reminder") {
      const id = keep({ body_doc: textDoc(o.title), body_text: o.title });
      notesActions.remind(id, o.reminder);
      done(id);
      toast.success(`I'll remind you ${lower(reminderLabel({ ...o.reminder, at: null }))}`, {
        action: {
          label: "Undo",
          onClick: () => {
            notesActions.remind(id, null);
            notesActions.trash(id);
          },
        },
      });
      return;
    }
    const items = o.items.map((t, n) => ({ id: uuid(), parent_id: null, text: t, checked: false, position: n + 1 }));
    done(keep({ title: o.title, items, items_total: items.length }, "list"));
  };

  const writing = !!text.trim();
  return (
    <div className={cn("note-write", phone ? "is-phone" : "is-desk")}>
      {offers.length > 0 && (
        <div className="note-offers" role="group" aria-label="What this could be">
          {offers.map((o) => {
            const [Icon, words] = said(o);
            return (
              <button key={o.kind} type="button" onClick={() => take(o)} className="note-chip note-fade-in">
                <Icon className="h-4 w-4 shrink-0" aria-hidden />
                <span className="truncate">{words}</span>
              </button>
            );
          })}
        </div>
      )}
      <form
        className="note-write-box"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <textarea
          ref={field}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && text) {
              e.stopPropagation();
              setText("");
            }
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            if (writing) save();
          }}
          aria-label="Write anything"
          placeholder={label ? `Write something for ${label.name}` : phone || beside ? "Write anything" : "Write anything: a note, things to buy, something to remember"}
        />
        {!writing && (
          <span className="flex shrink-0 items-center">
            <IconButton label="New list" icon={ListChecks} onClick={() => onNew("list", "")} />
            <IconButton label="New voice note" icon={Mic} onClick={() => onNew("voice", "")} />
            <AddImageButton label="New picture note" className="ui-ib" onFiles={onFiles} onPhotos={onPhotos} />
          </span>
        )}
        {writing ? (
          <button type="submit" aria-label="Save as a note" className="note-write-go">
            <ArrowUp className="h-5 w-5" aria-hidden />
          </button>
        ) : (
          <button type="button" aria-label="New note" onClick={() => onNew("text", "")} className="note-write-go" data-wide={!phone || undefined}>
            <Pencil className="h-[18px] w-[18px]" aria-hidden />
            {!phone && <span>Note</span>}
          </button>
        )}
      </form>
    </div>
  );
}

const lower = (s: string) => (/^(?:Today|Tomorrow)/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : `on ${s}`);

function said(o: Offer): [typeof Mic, string] {
  if (o.kind === "ask") return [Search, "Look in your notes"];
  if (o.kind === "shopping") return [ShoppingBasket, o.items.length === 1 ? `Add ${o.items[0].charAt(0).toLowerCase()}${o.items[0].slice(1)} to Shopping` : `Add ${o.items.length} things to Shopping`];
  if (o.kind === "reminder") return [AlarmClock, `Remind me ${lower(reminderLabel({ ...o.reminder, at: null }))}`];
  return [ListChecks, o.title ? `Make the list “${o.title}”` : `Make a list of ${o.items.length}`];
}
