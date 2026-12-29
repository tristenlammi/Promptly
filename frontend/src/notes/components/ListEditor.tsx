import { DndContext, KeyboardSensor, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Store, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { IconButton } from "@/components/shared/IconButton";
import { Menu } from "@/components/shared/Menu";
import { cn } from "@/utils/cn";

import { aisleName, keptByAisle } from "../aisles";
import { aisleFor, aislesOf, takeOff, toAisle } from "../lists";
import { grouped } from "../ops";
import { addFlusher, notesActions } from "../store";
import { uuid, type Note, type NoteItem } from "../types";

/**
 * A list being changed: reword a line, take it off, drag it to its place (or
 * its aisle). Enter adds a line below (splitting the words at the cursor),
 * Backspace on an empty one takes it off, Tab and Shift+Tab move it in and
 * out, arrows move between lines. Each change is its own small request, so
 * two people at one list never clash. What is ticked can only be taken off.
 */

type Focus = { id: string; caret: number | "end" } | null;

function pos(i: NoteItem | undefined): number {
  return i?.position ?? 0;
}

export function ListEditor({ note, focusOn }: { note: Note; focusOn?: string | null }) {
  const all = useMemo(() => grouped(note.items), [note.items]);
  const open = all.filter((i) => !i.checked);
  const ids = useMemo(() => new Set(all.map((i) => i.id)), [all]);
  const openTops = open.filter((i) => !i.parent_id || !ids.has(i.parent_id) || !open.some((p) => p.id === i.parent_id));
  const kidsOf = useCallback((pid: string) => open.filter((i) => i.parent_id === pid), [open]);
  const refs = useRef(new Map<string, HTMLTextAreaElement>());
  const [focus, setFocus] = useState<Focus>(focusOn ? { id: focusOn, caret: "end" } : null);
  const [aisleMenu, setAisleMenu] = useState<{ item: NoteItem; at: HTMLElement } | null>(null);
  const [aisleOpen, setAisleOpen] = useState(false);
  const byAisle = keptByAisle(note);
  /** An aisle line before ``i`` when its aisle differs from the item above. */
  const aisleLine = (list: NoteItem[], at: number) => {
    if (!byAisle) return null;
    const a = list[at]?.aisle;
    if (!a) return null;
    const prev = list.slice(0, at).reverse().find((x) => x.aisle);
    if (prev && prev.aisle === a) return null;
    return (
      <li key={`aisle-${a}-${list[at].id}`} className="note-aisle list-none" data-aisle={a}>
        {aisleName(a)}
      </li>
    );
  };

  useLayoutEffect(() => {
    if (!focus) return;
    const el = refs.current.get(focus.id);
    if (!el) return;
    el.focus();
    const at = focus.caret === "end" ? el.value.length : Math.min(focus.caret, el.value.length);
    el.setSelectionRange(at, at);
    setFocus(null);
  }, [focus, note.items]);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 120, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // ------------------------------------------------------------ edits
  const addAfter = (cur: NoteItem, text: string) => {
    const hasKids = !cur.parent_id && kidsOf(cur.id).length > 0;
    const parent = cur.parent_id ? cur.parent_id : hasKids ? cur.id : null;
    const id = notesActions.addItem(note.id, { id: uuid(), text, parent_id: parent }, cur.id);
    setFocus({ id, caret: 0 });
  };

  const indent = (cur: NoteItem) => {
    if (cur.parent_id || kidsOf(cur.id).length) return;
    const at = openTops.findIndex((t) => t.id === cur.id);
    const parent = at > 0 ? openTops[at - 1] : null;
    if (!parent) return;
    notesActions.patchItem(note.id, cur.id, { parent_id: parent.id });
    setFocus({ id: cur.id, caret: "end" });
  };

  const outdent = (cur: NoteItem) => {
    if (!cur.parent_id) return;
    const siblings = note.items.filter((i) => i.parent_id === cur.parent_id && i.id !== cur.id).sort((a, b) => pos(a) - pos(b));
    const parent = note.items.find((i) => i.id === cur.parent_id);
    const after = siblings.filter((s) => pos(s) > pos(cur));
    if (!after.length) notesActions.patchItem(note.id, cur.id, { parent_id: null });
    else {
      const lastKid = pos(siblings[siblings.length - 1]);
      const nextTop = note.items.filter((i) => !i.parent_id && pos(i) > pos(parent)).sort((a, b) => pos(a) - pos(b))[0];
      const p = nextTop ? (lastKid + pos(nextTop)) / 2 : lastKid + 1;
      notesActions.patchItem(note.id, cur.id, { parent_id: null, position: p });
    }
    setFocus({ id: cur.id, caret: "end" });
  };

  const remove = (cur: NoteItem, focusPrev: boolean) => {
    const at = open.findIndex((i) => i.id === cur.id);
    const prev = at > 0 ? open[at - 1] : null;
    notesActions.deleteItem(note.id, cur.id);
    if (focusPrev && prev) setFocus({ id: prev.id, caret: "end" });
  };

  const onDragEnd = (e: DragEndEvent) => {
    const a = String(e.active.id);
    const o = e.over ? String(e.over.id) : null;
    if (!o || a === o) return;
    const item = note.items.find((i) => i.id === a);
    const target = note.items.find((i) => i.id === o);
    if (!item || !target || (item.parent_id ?? null) !== (target.parent_id ?? null)) return;
    if (!item.parent_id) {
      // A top-level item moves with its own items.
      const tops = openTops.filter((t) => t.id !== a);
      const from = openTops.findIndex((t) => t.id === a);
      const to = openTops.findIndex((t) => t.id === o);
      const idx = tops.findIndex((t) => t.id === o) + (to > from ? 1 : 0);
      const before = tops[idx - 1];
      const after = tops[idx];
      const groupEnd = before ? Math.max(pos(before), ...note.items.filter((i) => i.parent_id === before.id).map(pos)) : null;
      const lo = groupEnd ?? (after ? pos(after) - 1 : 0);
      const hi = after ? pos(after) : lo + 2;
      const kids = note.items.filter((i) => i.parent_id === a).sort((x, y) => pos(x) - pos(y));
      const step = (hi - lo) / (kids.length + 2);
      // Kept by aisle: dropped on an item, it joins that item's aisle.
      const aisle = byAisle && target.aisle && target.aisle !== item.aisle ? target.aisle : undefined;
      notesActions.patchItem(note.id, a, aisle ? { position: lo + step, aisle } : { position: lo + step });
      kids.forEach((k, n) => notesActions.patchItem(note.id, k.id, { position: lo + step * (n + 2) }));
    } else {
      const sibs = open.filter((i) => i.parent_id === item.parent_id && i.id !== a);
      const from = open.filter((i) => i.parent_id === item.parent_id).findIndex((i) => i.id === a);
      const to = open.filter((i) => i.parent_id === item.parent_id).findIndex((i) => i.id === o);
      const idx = sibs.findIndex((t) => t.id === o) + (to > from ? 1 : 0);
      const parent = note.items.find((i) => i.id === item.parent_id);
      const lo = sibs[idx - 1] ? pos(sibs[idx - 1]) : pos(parent);
      const nextTop = note.items.filter((i) => !i.parent_id && pos(i) > pos(parent)).sort((x, y) => pos(x) - pos(y))[0];
      const hi = sibs[idx] ? pos(sibs[idx]) : nextTop ? pos(nextTop) : lo + 2;
      notesActions.patchItem(note.id, a, { position: (lo + hi) / 2 });
    }
  };

  const row = (i: NoteItem) => (
    <ItemRow
      key={i.id}
      noteId={note.id}
      item={i}
      indented={!!i.parent_id && ids.has(i.parent_id)}
      inputRef={(el) => (el ? refs.current.set(i.id, el) : refs.current.delete(i.id))}
      onText={(text) => notesActions.patchItem(note.id, i.id, { text })}
      onRemove={() => takeOff(note, i)}
      onAisle={
        byAisle && !i.parent_id
          ? (el) => {
              setAisleMenu({ item: i, at: el });
              setAisleOpen(true);
            }
          : undefined
      }
      onKey={(e, el) => {
        const caret = el.selectionStart ?? 0;
        const atStart = caret === 0 && el.selectionEnd === 0;
        const at = open.findIndex((x) => x.id === i.id);
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault();
          const before = el.value.slice(0, caret);
          const rest = el.value.slice(el.selectionEnd ?? caret);
          if (before !== i.text) notesActions.patchItem(note.id, i.id, { text: before });
          addAfter(i, rest);
        } else if (e.key === "Backspace" && atStart) {
          if (!el.value) {
            e.preventDefault();
            remove(i, true);
          } else if (at > 0) {
            e.preventDefault();
            const prev = open[at - 1];
            notesActions.patchItem(note.id, prev.id, { text: prev.text + el.value });
            notesActions.deleteItem(note.id, i.id);
            setFocus({ id: prev.id, caret: prev.text.length });
          }
        } else if (e.key === "Tab") {
          e.preventDefault();
          if (e.shiftKey) outdent(i);
          else indent(i);
        } else if (e.key === "ArrowUp" && caret === 0 && at > 0) {
          e.preventDefault();
          setFocus({ id: open[at - 1].id, caret: "end" });
        } else if (e.key === "ArrowDown" && caret === el.value.length && at < open.length - 1) {
          e.preventDefault();
          setFocus({ id: open[at + 1].id, caret: "end" });
        }
      }}
    />
  );

  return (
    <div className="flex flex-col">
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={openTops.map((t) => t.id)} strategy={verticalListSortingStrategy}>
          <ul aria-label="List items" className="flex flex-col">
            {openTops.flatMap((t, at) => {
              const kids = kidsOf(t.id);
              const line = aisleLine(openTops, at);
              return [
                line,
                <SortableGroup key={t.id} id={t.id}>
                  {row(t)}
                  {kids.length > 0 && (
                    <SortableContext items={kids.map((k) => k.id)} strategy={verticalListSortingStrategy}>
                      <ul className="flex flex-col">
                        {kids.map((k) => (
                          <SortableGroup key={k.id} id={k.id}>
                            {row(k)}
                          </SortableGroup>
                        ))}
                      </ul>
                    </SortableContext>
                  )}
                </SortableGroup>,
              ];
            })}
          </ul>
        </SortableContext>
      </DndContext>

      {all.some((i) => i.checked) && (
        <>
          <p className="note-aisle">{note.shopping ? "In the basket" : "Done"}</p>
          <ul className="flex flex-col">
            {all
              .filter((i) => i.checked)
              .map((i) => (
                <li key={i.id} className="flex min-h-11 list-none items-center gap-2 pl-9">
                  <span className="note-muted min-w-0 flex-1 line-through [overflow-wrap:anywhere]">{i.text}</span>
                  <IconButton label={`Remove ${i.text}`} icon={X} tooltip={false} className="h-11 w-11 rounded-full" onClick={() => takeOff(note, i)} />
                </li>
              ))}
          </ul>
        </>
      )}

      <Menu
        open={aisleOpen}
        onClose={() => setAisleOpen(false)}
        anchor={aisleMenu?.at ?? null}
        placement="bottom-end"
        label={aisleMenu ? `The aisle for ${aisleMenu.item.text}` : "Aisle"}
        items={aisleMenu ? aislesOf(note).map((x) => ({ label: x.name, checked: aisleFor(aisleMenu.item) === x.key, onSelect: () => toAisle(note, aisleMenu.item, x.key) })) : []}
      />
    </div>
  );
}

function SortableGroup({ id, children }: { id: string; children: React.ReactNode }) {
  const { setNodeRef, transform, transition, isDragging, attributes, listeners } = useSortable({ id });
  const style: CSSProperties = { transform: CSS.Translate.toString(transform), transition, zIndex: isDragging ? 5 : undefined, opacity: isDragging ? 0.85 : undefined };
  return (
    <HandleContext.Provider value={{ attributes, listeners }}>
      <li ref={setNodeRef} style={style} className="list-none">
        {children}
      </li>
    </HandleContext.Provider>
  );
}

const HandleContext = createContext<{ attributes: object; listeners: object | undefined } | null>(null);

function ItemRow({
  noteId,
  item,
  indented,
  inputRef,
  onText,
  onRemove,
  onAisle,
  onKey,
}: {
  noteId: string;
  item: NoteItem;
  indented: boolean;
  inputRef: (el: HTMLTextAreaElement | null) => void;
  onText: (t: string) => void;
  onRemove: () => void;
  onAisle?: (at: HTMLElement) => void;
  onKey: (e: React.KeyboardEvent<HTMLTextAreaElement>, el: HTMLTextAreaElement) => void;
}) {
  const handle = useContext(HandleContext);
  const [text, setText] = useState(item.text);
  const focused = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const el = useRef<HTMLTextAreaElement | null>(null);

  // Someone else's edit shows unless you're typing in this item.
  useEffect(() => {
    if (!focused.current && !timer.current) setText(item.text);
  }, [item.text]);

  const fit = () => {
    const t = el.current;
    if (!t) return;
    t.style.height = "auto";
    t.style.height = `${t.scrollHeight}px`;
  };
  useLayoutEffect(fit, [text]);

  const save = (v: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      if (v !== itemText.current) onTextRef.current(v);
    }, 350);
  };
  const latest = useRef(text);
  latest.current = text;
  const itemText = useRef(item.text);
  itemText.current = item.text;
  const onTextRef = useRef(onText);
  onTextRef.current = onText;
  const flushNow = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
      if (latest.current !== itemText.current) onTextRef.current(latest.current);
    }
  }, []);
  useEffect(() => {
    const off = addFlusher(noteId, flushNow);
    return () => {
      off();
      flushNow();
    };
  }, [noteId, flushNow]);

  const label = item.text.trim() || "Empty item";
  return (
    <div className={cn("note-edit", indented && "pl-7")}>
      <button type="button" aria-label={`Move ${label}`} className="ui-ib h-11 w-8 cursor-grab touch-none" {...(handle?.attributes as object)} {...(handle?.listeners as object)}>
        <GripVertical className="h-[18px] w-[18px]" />
      </button>
      <textarea
        ref={(t) => {
          el.current = t;
          inputRef(t);
        }}
        rows={1}
        value={text}
        aria-label="List item"
        onFocus={() => (focused.current = true)}
        onBlur={() => {
          focused.current = false;
          flushNow();
        }}
        onChange={(e) => {
          setText(e.target.value.replace(/\n/g, " "));
          save(e.target.value.replace(/\n/g, " "));
        }}
        onKeyDown={(e) => {
          if (["Enter", "Backspace", "Tab"].includes(e.key)) flushNow();
          onKey(e, e.currentTarget);
        }}
      />
      {onAisle && <IconButton label={`The aisle for ${label}`} icon={Store} tooltip={false} className="h-11 w-11 rounded-full" onClick={(e) => onAisle(e.currentTarget)} />}
      <IconButton label={`Take ${label} off`} icon={X} tooltip={false} className="h-11 w-11 rounded-full" onClick={onRemove} />
    </div>
  );
}
