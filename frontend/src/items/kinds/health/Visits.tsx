import { ChevronRight, FileText, Plus } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/shared/Button";
import { TextArea } from "@/components/shared/Field";
import { List, ListRow } from "@/components/shared/ListRow";
import { daysBetween } from "@/items/ui/format";

import { putRow, tell, type Item } from "./edit";
import { Questions, VisitForm } from "./forms";
import { ahead, dayWords } from "./say";
import type { Appointment } from "./types";

const nameOf = (a: Appointment) => a.who || a.title || "Visit";

export function Visits({ item, now, hit, go, onReport }: { item: Item; now: string; hit: string | null; go: (tab: string, id?: string) => void; onReport: () => void }) {
  const { data } = item;
  const today = now.slice(0, 10);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Appointment | null>(null);
  const [n, setN] = useState(20);
  const coming = data.appointments.filter((a) => !a.done && a.at.slice(0, 10) >= today);
  const before = data.appointments.filter((a) => a.done || a.at.slice(0, 10) < today).reverse();
  const at = data.appointments.find((a) => a.id === hit) ?? coming[0];
  const past = !!at && before.includes(at);

  const row = (a: Appointment) => (
    <ListRow
      key={a.id}
      title={`${nameOf(a)}, ${dayWords(a.at.slice(0, 10), today)}`}
      subtitle={(a.notes || (a.who ? a.title : "") || a.location || (before.includes(a) ? "Nothing written down" : "")).split("\n")[0]}
      trailing={<ChevronRight className="h-5 w-5" aria-hidden />}
      onClick={() => go("visits", a.id)}
    />
  );
  const others = coming.filter((a) => a !== at);
  const older = before.filter((a) => a !== at);
  const form = (
    <VisitForm
      item={item}
      open={adding}
      editing={editing}
      onClose={() => (setAdding(false), setEditing(null))}
      onSave={(a) => {
        putRow(item, "appointments", a);
        const was = editing;
        if (!was) go("visits", a.id);
        tell(was ? "Saved" : `${nameOf(a)}, ${dayWords(a.at.slice(0, 10), today)}`, () => (was ? putRow(item, "appointments", was) : item.update((d) => void (d.appointments = d.appointments.filter((x) => x.id !== a.id)))));
      }}
    />
  );
  const add = item.canEdit && (
    <Button className="mt-4" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)}>
      Add a visit
    </Button>
  );

  return (
    <>
      {at ? (
        <>
          <h2 className="he-title">
            {nameOf(at)}, {dayWords(at.at.slice(0, 10), today)}
          </h2>
          <p className="he-sub">
            {[`${new Date(`${at.at.slice(0, 10)}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long" })} at ${at.at.slice(11, 16)}`, at.location].filter(Boolean).join(", ")}.{at.who && at.title ? ` ${at.title}.` : ""}
            {!past && daysBetween(today, at.at.slice(0, 10)) < 14 && ` ${ahead(at.at.slice(0, 10), today)}.`}
          </p>
          {past || at.at < now ? <Said key={at.id} item={item} a={at} /> : null}
          {(!past || at.questions.length > 0) && (
            <>
              <h3 className="he-h !mt-4">{past ? "What you wanted to ask" : "To ask"}</h3>
              <Questions
                list={at.questions}
                canEdit={item.canEdit && !past}
                onChange={(next, said) => {
                  const was = at.questions;
                  const set = (questions: string[]) =>
                    item.update((d) => {
                      const a = d.appointments.find((x) => x.id === at.id);
                      if (a) a.questions = [...questions];
                    });
                  set(next);
                  if (said) tell(said, () => set(was));
                }}
              />
            </>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            {!past && (
              <Button leftIcon={<FileText className="h-4 w-4" />} onClick={onReport}>
                Get ready for this visit
              </Button>
            )}
            {item.canEdit && <Button onClick={() => setEditing(at)}>Change</Button>}
          </div>
        </>
      ) : (
        <>
          <h2 className="he-title">Visits</h2>
          <p className="he-sub">{before.length ? "Nothing planned." : "Write down when you see a doctor or a dentist: you're reminded, your questions wait here, and one page has all they need."}</p>
        </>
      )}
      {others.length > 0 && (
        <>
          <h3 className="he-h">Also coming</h3>
          <List>{others.map(row)}</List>
        </>
      )}
      {older.length > 0 && (
        <>
          <h3 className="he-h">Before</h3>
          <List>{older.slice(0, n).map(row)}</List>
          {older.length > n && (
            <button type="button" className="he-more" onClick={() => setN(n + 100)}>
              Older ones
            </button>
          )}
        </>
      )}
      {add}
      {form}
    </>
  );
}

/** What was said, written where it's read; saved when they leave it. */
function Said({ item, a }: { item: Item; a: Appointment }) {
  const [text, setText] = useState(a.notes);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!busy) setText(a.notes);
  }, [a.notes, busy]);
  if (!item.canEdit) return a.notes ? <p className="whitespace-pre-wrap text-[15px]">{a.notes}</p> : null;
  return (
    <TextArea
      aria-label="What was said"
      rows={Math.min(12, Math.max(3, text.split("\n").length + 1))}
      maxLength={4000}
      placeholder="What was said, and what comes next"
      value={text}
      onFocus={() => setBusy(true)}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        setBusy(false);
        if (text === a.notes) return;
        item.update((d) => {
          const x = d.appointments.find((y) => y.id === a.id);
          if (!x) return;
          x.notes = text;
          if (text.trim()) x.done = true;
        });
        tell("Saved");
      }}
    />
  );
}
