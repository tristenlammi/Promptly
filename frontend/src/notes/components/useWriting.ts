import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { changes, compose } from "../mixed";
import { notesActions, runFlushers } from "../store";
import type { DocNode, Note } from "../types";

/**
 * What is typed in an open note, saved as you go: the title after half a
 * second, the text (with its lines to tick) a little later, a tick at once.
 * ``flush`` saves what is still waiting; it runs by itself when the note is
 * closed or the page goes away.
 */
export function useWriting(note: Note) {
  const id = note.id;
  const [title, setTitle] = useState(note.title);
  const typing = useRef(false);
  const titleTimer = useRef<number | null>(null);
  const titleNext = useRef(note.title);
  useEffect(() => {
    if (!typing.current && !titleTimer.current) setTitle(note.title);
  }, [note.title]);

  const body = useMemo(() => (note.kind === "text" ? compose(note.body_doc, note.items) : null), [note.kind, note.body_doc, note.items]);
  const bodyTimer = useRef<number | null>(null);
  const bodyNext = useRef<{ doc: DocNode | null; base: DocNode | null } | null>(null);

  const saveBody = useCallback(() => {
    if (bodyTimer.current) window.clearTimeout(bodyTimer.current);
    bodyTimer.current = null;
    const next = bodyNext.current;
    bodyNext.current = null;
    if (!next) return;
    const c = changes(next.base, next.doc);
    // New lines first, so the text never names one that isn't there.
    for (const i of c.add) notesActions.addItem(id, { id: i.id, text: i.text, checked: i.checked }, i.after);
    if (c.body) notesActions.patch(id, { body_doc: c.body.doc }, c.body.base);
    for (const e of c.edit) notesActions.patchItem(id, e.id, e.fields);
    for (const gone of c.gone) notesActions.deleteItem(id, gone);
  }, [id]);
  const saveTitle = useCallback(() => {
    if (!titleTimer.current) return;
    window.clearTimeout(titleTimer.current);
    titleTimer.current = null;
    notesActions.patch(id, { title: titleNext.current });
  }, [id]);
  const flush = useCallback(() => {
    runFlushers(id);
    saveTitle();
    saveBody();
  }, [id, saveTitle, saveBody]);

  useEffect(() => {
    const away = () => document.visibilityState === "hidden" && flush();
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", away);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", away);
      flush();
    };
  }, [flush]);

  return {
    flush,
    title: {
      value: title,
      set: (v: string) => {
        setTitle(v);
        titleNext.current = v;
        if (titleTimer.current) window.clearTimeout(titleTimer.current);
        titleTimer.current = window.setTimeout(saveTitle, 500);
      },
      focus: () => (typing.current = true),
      blur: () => {
        typing.current = false;
        saveTitle();
      },
    },
    body,
    setBody: (doc: DocNode | null, base: DocNode | null, now?: boolean) => {
      bodyNext.current = { doc, base };
      if (now) return saveBody();
      if (bodyTimer.current) window.clearTimeout(bodyTimer.current);
      bodyTimer.current = window.setTimeout(saveBody, 600);
    },
  };
}
