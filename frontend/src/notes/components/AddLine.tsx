import { Plus } from "lucide-react";
import { useMemo, useState, type RefObject } from "react";

import { IconButton } from "@/components/shared/IconButton";

import { addLines, forShop } from "../lists";
import { keyOf } from "../store";
import type { Note } from "../types";

const HOW_MANY = 8;

/** Always in reach under a list: what is often bought, one tap away, and the
 *  box to add something. */
export function AddLine({ note, onAdded, field, showOften = true }: { note: Note; onAdded: (ids: string[]) => void; field: RefObject<HTMLInputElement>; showOften?: boolean }) {
  const [text, setText] = useState("");
  const shop = forShop(note);
  const often = useMemo(() => {
    if (!shop || !showOften) return [];
    const on = new Set(note.items.filter((i) => !i.checked).map((i) => keyOf(i.text)));
    return (note.often ?? []).filter((t) => !on.has(keyOf(t))).slice(0, HOW_MANY);
  }, [shop, showOften, note.items, note.often]);
  const add = (words: string) => {
    const ids = addLines(note, words);
    if (ids.length) onAdded(ids);
  };
  return (
    <div className="shrink-0">
      {often.length > 0 && (
        <div role="group" aria-label="Often on this list" className="note-often">
          {often.map((t) => (
            <button key={t} type="button" className="note-tag" onClick={() => add(t)}>
              <Plus className="h-4 w-4" aria-hidden />
              {t}
            </button>
          ))}
        </div>
      )}
      <form
        className="note-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          add(text);
          setText("");
        }}
      >
        <input
          ref={field}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            // A pasted list is a line each.
            const pasted = e.clipboardData.getData("text/plain");
            if (!/\S\s*\n\s*\S/.test(pasted)) return;
            e.preventDefault();
            add(pasted);
          }}
          enterKeyHint="done"
          autoComplete="off"
          maxLength={1000}
          aria-label="Add to the list"
          placeholder={shop ? "Add milk, eggs…" : "Add something…"}
        />
        <IconButton type="submit" label="Add" icon={Plus} className="h-11 w-11 rounded-full" />
      </form>
    </div>
  );
}
