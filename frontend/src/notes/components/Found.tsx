import { CalendarDays, Check, ListChecks, Loader2, MapPin, Sparkles, UserRound, UtensilsCrossed, X, type LucideIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { IconButton } from "@/components/shared/IconButton";
import { useEditorModel } from "@/lib/editorModel";
import { apiErrorMessage } from "@/utils/apiError";

import { notesApi } from "../api";
import { doFound, FoundError, whenWords, type Done } from "../doFound";
import { findIn, fromLook, type Found as Thing } from "../found";
import { notesActions, sentAll } from "../store";
import { docText, type Note } from "../types";
import { TasksSheet } from "./NoteTools";

const LOOK: Record<Thing["kind"], { icon: LucideIcon; button: string }> = {
  event: { icon: CalendarDays, button: "Add to calendar" },
  contact: { icon: UserRound, button: "Save the contact" },
  place: { icon: MapPin, button: "Save the place" },
  recipe: { icon: UtensilsCrossed, button: "Save to Recipes" },
  tasks: { icon: ListChecks, button: "Make tasks" },
};

function wordsOf(f: Thing): [string, string] {
  if (f.kind === "event") return [f.title, whenWords(f) + (f.place ? `, ${f.place}` : "")];
  if (f.kind === "contact") return [f.name, [f.phone, f.email].filter(Boolean).join(", ")];
  if (f.kind === "place") return [f.name, f.name === f.address ? "" : f.address];
  if (f.kind === "recipe") return ["This is a recipe", ""];
  return [f.tasks.length === 1 ? "1 thing to do" : `${f.tasks.length} things to do`, f.tasks.slice(0, 3).map((t) => t.title).join(", ")];
}

type State = { busy?: boolean; done?: Done; error?: { words: string; href?: string } };

/** What a note says that something can be done with, a button each. Found by
 *  rules on this device; only "Look closer" lets AI read the note. */
export function Found({ note }: { note: Note }) {
  const navigate = useNavigate();
  const model = useEditorModel();
  const [seen, setSeen] = useState<Thing[] | null>(null); // what a model saw
  const [looking, setLooking] = useState<null | "busy" | "none" | { error: string }>(null);
  const [state, setState] = useState<Record<string, State>>({});
  const [tasks, setTasks] = useState<Extract<Thing, { kind: "tasks" }> | null>(null);
  const off = useMemo(() => note.found_off ?? [], [note.found_off]);
  // What was done here stays until the note is closed, so it can be undone.
  const kept = useRef(new Map<string, Thing>());

  const things = useMemo(() => {
    const out: Thing[] = [];
    const put = (f: Thing) => {
      if (!out.some((x) => x.key === f.key || (x.kind === f.kind && (f.kind === "recipe" || f.kind === "tasks" || (x.kind === "event" && f.kind === "event" && x.date === f.date && x.start === f.start))))) out.push(f);
    };
    for (const f of [...kept.current.values()].filter((k) => state[k.key]?.done)) put(f);
    for (const f of findIn(note)) put(f);
    for (const f of seen ?? []) if (!off.includes(f.key)) put(f);
    return out;
  }, [note, seen, state, off]);

  const say = (key: string, s: State) => setState((x) => ({ ...x, [key]: s }));
  const no = (key: string) => notesActions.me(note.id, { found_off: [...off.filter((k) => k !== key), key].slice(-100) });
  const done = (f: Thing, d: Done) => {
    kept.current.set(f.key, f);
    say(f.key, { done: d });
    no(f.key); // it isn't offered again
  };
  const run = async (f: Thing) => {
    if (f.kind === "tasks") return setTasks(f);
    say(f.key, { busy: true });
    try {
      done(f, await doFound(note, f));
    } catch (e) {
      say(f.key, { error: e instanceof FoundError ? { words: e.message, href: e.href } : { words: navigator.onLine === false ? "You're offline. Try again when you're back." : apiErrorMessage(e, "That didn't work. Try again.") } });
    }
  };
  const undo = async (f: Thing, d: Done) => {
    say(f.key, { done: d, busy: true });
    try {
      await d.undo?.();
      kept.current.delete(f.key);
      say(f.key, {});
      notesActions.me(note.id, { found_off: off.filter((k) => k !== f.key) });
    } catch (e) {
      say(f.key, { done: d, error: { words: apiErrorMessage(e, "Couldn't undo that.") } });
    }
  };
  const look = async () => {
    if (!model.providerId || !model.modelId || looking === "busy") return;
    setLooking("busy");
    try {
      if (!(await sentAll(note.id))) return setLooking({ error: "You're offline. Connect to let AI read this note." });
      const p = await notesApi.ai(note.id, "look", { provider_id: model.providerId, model_id: model.modelId });
      const got = p.action === "look" ? fromLook(p) : [];
      const more = got.filter((g) => !things.some((t) => t.key === g.key));
      setSeen(got);
      setLooking(more.length ? null : "none");
    } catch (e) {
      setLooking({ error: apiErrorMessage(e, "AI couldn't read it just now. Try again.") });
    }
  };

  const long = (note.kind === "list" ? note.items.map((i) => i.text).join(" ") : docText(note.body_doc, note.items)).length >= 40;
  const canLook = !!model.providerId && !!model.modelId && !note.shopping && (long || things.length > 0) && !seen;
  if (!things.length && !canLook && !looking) return null;

  return (
    <section aria-label="What you can do with this note" className="note-founds">
      {things.map((f) => {
        const s = state[f.key] ?? {};
        const d = s.done;
        const [name, small] = wordsOf(f);
        const Icon = d ? Check : LOOK[f.kind].icon;
        return (
          <div key={f.key} className="note-found" data-ok={d ? "" : undefined}>
            <Icon key={d ? "ok" : "no"} className="h-5 w-5" aria-hidden />
            <div className="min-w-0 flex-1 py-1.5" role={d || s.error ? "status" : undefined}>
              <div className="truncate text-[15px] font-medium">{name}</div>
              {(s.error || d || small) && <div className="line-clamp-2 text-[13px] note-muted">{s.error ? s.error.words : d ? d.words : small}</div>}
            </div>
            {d ? (
              <>
                {d.href && (
                  <button type="button" className="note-text-btn" onClick={() => navigate(d.href!)}>
                    Open
                  </button>
                )}
                {d.undo && (
                  <button type="button" disabled={s.busy} className="note-text-btn" onClick={() => void undo(f, d)}>
                    Undo
                  </button>
                )}
              </>
            ) : (
              <>
                <button type="button" disabled={s.busy} className="note-text-btn" onClick={() => (s.error?.href ? navigate(s.error.href) : void run(f))}>
                  {s.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Busy" /> : s.error ? (s.error.href ? "Look in Maps" : "Try again") : LOOK[f.kind].button}
                </button>
                <IconButton label={`Not for “${name}”`} icon={X} tooltip={false} className="-ml-2 h-11 w-9 rounded-full" onClick={() => no(f.key)} />
              </>
            )}
          </div>
        );
      })}
      {(canLook || looking) && (
        <div className="note-found">
          <Sparkles className="h-5 w-5" aria-hidden />
          <div className="min-w-0 flex-1 py-1.5 text-[13px] note-muted" role="status">
            {looking === "busy" ? "Reading it…" : looking === "none" ? "Nothing more in this note." : looking ? looking.error : "AI can read this note for dates, people and places."}
          </div>
          {looking !== "none" && (
            <button type="button" disabled={looking === "busy"} className="note-text-btn" onClick={() => void look()}>
              {looking === "busy" ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Busy" /> : "Look closer"}
            </button>
          )}
        </div>
      )}
      {tasks && (
        <TasksSheet
          note={note}
          tasks={tasks.tasks}
          onClose={() => setTasks(null)}
          onDone={(out) => done(tasks, { words: `On ${out.list} in Tasks`, href: out.href, undo: () => notesApi.undoTasks(note.id, out.file_id, out.task_ids) })}
        />
      )}
    </section>
  );
}
