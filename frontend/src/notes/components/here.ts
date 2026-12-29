import { useEffect } from "react";

import { sayHere, useNotes } from "../store";
import type { Note, NoteUser } from "../types";

const EVERY = 25_000;
const NOBODY: string[] = [];

/** While you have a shared note open the others can see that, and you see
 *  who else has it open. */
export function useHere(note: Note): NoteUser[] {
  const local = useNotes((s) => !!s.drafts[note.id]);
  const on = note.shared && !local && !note.trashed_at;
  const id = note.id;
  useEffect(() => {
    if (!on) return;
    const say = () => void sayHere(id, document.visibilityState === "visible");
    say();
    const t = window.setInterval(() => document.visibilityState === "visible" && say(), EVERY);
    document.addEventListener("visibilitychange", say);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", say);
      void sayHere(id, false);
    };
  }, [id, on]);
  const here = useNotes((s) => (on ? s.here[id] ?? NOBODY : NOBODY));
  const users = useNotes((s) => s.users);
  return here.map((u) => users[u]).filter(Boolean);
}
