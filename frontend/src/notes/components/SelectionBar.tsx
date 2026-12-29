import { Archive, ArchiveRestore, Box, Palette, Pin, PinOff, RotateCcw, Tag, Trash2, X } from "lucide-react";
import { useRef, useState, type ComponentType, type RefObject } from "react";

import { noteOps } from "../actions";
import type { Note } from "../types";
import { ColorGrid } from "./pickers";
import { Pop } from "./Pop";

/** What to do with the notes you picked: along the top with a mouse, along
 *  the bottom with a finger. */
export function SelectionBar({ notes, trash, phone, onLabels, onDone }: { notes: Note[]; trash: boolean; phone: boolean; onLabels: (ids: string[], at: HTMLElement) => void; onDone: () => void }) {
  const [colours, setColours] = useState(false);
  const colour = useRef<HTMLButtonElement>(null);
  const label = useRef<HTMLButtonElement>(null);
  const ids = notes.map((n) => n.id);
  const pinned = notes.length > 0 && notes.every((n) => n.pinned);
  const archived = notes.length > 0 && notes.every((n) => n.archived);
  const act = (Icon: ComponentType<{ className?: string }>, name: string, run: () => void, ref?: RefObject<HTMLButtonElement>) =>
    phone ? (
      <button key={name} ref={ref} type="button" onClick={run} className="flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-2xl text-[12px] text-[var(--text-muted)] active:bg-[var(--hover)]">
        <Icon className="h-5 w-5 shrink-0" />
        <span className="max-w-full truncate">{name}</span>
      </button>
    ) : (
      <button key={name} ref={ref} type="button" onClick={run} className="note-text-btn inline-flex items-center gap-2">
        <Icon className="h-[18px] w-[18px]" />
        {name}
      </button>
    );
  const acts = trash
    ? [
        act(RotateCcw, "Restore", () => (noteOps.restore(ids), onDone())),
        act(Trash2, "Delete forever", async () => {
          if (await noteOps.forever(ids)) onDone();
        }),
      ]
    : [
        act(Box, "Put away", () => (noteOps.away(ids), onDone())),
        act(pinned ? PinOff : Pin, pinned ? "Unpin" : "At hand", () => (noteOps.pin(ids, !pinned), onDone())),
        act(Palette, "Colour", () => setColours(true), colour),
        act(Tag, "Labels", () => label.current && onLabels(ids, label.current), label),
        act(archived ? ArchiveRestore : Archive, archived ? "Unarchive" : "Archive", () => (noteOps.archive(ids, !archived), onDone())),
        act(Trash2, "Delete", () => (noteOps.trash(ids), onDone())),
      ];
  return (
    <>
      <div role="toolbar" aria-label="Selected notes" className="note-top">
        <button type="button" aria-label="Clear selection" onClick={onDone} className="ui-ib h-11 w-11">
          <X className="h-5 w-5" />
        </button>
        <span aria-live="polite" className="min-w-0 flex-1 truncate px-1 text-[17px] font-semibold">
          {notes.length} selected
        </span>
        {!phone && acts}
      </div>
      {phone && (
        <div role="toolbar" aria-label="What to do with the selected notes" className="absolute inset-x-0 bottom-0 z-20 flex gap-1 border-t border-[var(--border)] bg-[var(--surface)] px-2 pb-safe pt-1.5">
          {acts}
        </div>
      )}
      {colours && (
        <Pop anchor={colour.current} label="Colour" onClose={() => setColours(false)} width={272}>
          <ColorGrid
            value={notes.every((n) => n.color === notes[0]?.color) ? notes[0]?.color ?? null : null}
            onPick={(c) => {
              noteOps.color(ids, c);
              setColours(false);
            }}
          />
        </Pop>
      )}
    </>
  );
}
