import { ArrowLeft, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Tick } from "@/components/shared/CheckRow";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { notesApi, type NoteVersion, type NoteVersionRow } from "../api";
import { quietDate } from "../board";
import { receive, sentAll, useNotes } from "../store";
import { bodyLines, docText, type Note } from "../types";
import { Sheet } from "./Sheet";

const WHY: Record<NoteVersionRow["reason"], string> = { edit: "Before it was changed", restore: "Before an older one was put back", ai: "Before AI changed it", send: "Before it was sent" };

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
export const momentOf = (iso: string) => `${quietDate(iso)}, ${time(iso)}`;

/** How the note was before, to look at and to put back. Putting one back
 *  keeps what is there now as an earlier version too. */
export function Versions({ note, onClose }: { note: Note; onClose: () => void }) {
  const me = useNotes((s) => s.uid);
  const users = useNotes((s) => s.users);
  const [rows, setRows] = useState<NoteVersionRow[] | null>(null);
  const [open, setOpen] = useState<NoteVersion | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void sentAll(note.id)
      .then(() => notesApi.versions(note.id))
      .then((v) => live && setRows(v))
      .catch((e) => live && setError(apiErrorMessage(e, navigator.onLine === false ? "You're offline. Connect to see earlier versions." : "Couldn't get the earlier versions.")));
    return () => {
      live = false;
    };
  }, [note.id]);

  const show = async (r: NoteVersionRow) => {
    setBusy(true);
    try {
      setOpen(await notesApi.version(note.id, r.id));
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't open that version."));
    } finally {
      setBusy(false);
    }
  };
  const back = async () => {
    if (!open) return;
    setBusy(true);
    try {
      if (!(await sentAll(note.id))) throw new Error("offline");
      receive(await notesApi.restoreVersion(note.id, open.id));
      toast.success(`The note is as it was ${momentOf(open.created_at).replace(/^(Today|Yesterday)/, (w) => w.toLowerCase())}`);
      onClose();
    } catch (e) {
      toast.error(e instanceof Error && e.message === "offline" ? "You're offline. Connect to put it back." : apiErrorMessage(e, "Couldn't put it back. Try again."));
      setBusy(false);
    }
  };

  const snap = open?.snapshot;
  return (
    <Sheet
      title={open ? momentOf(open.created_at) : "Earlier versions"}
      onClose={onClose}
      footer={
        open ? (
          <>
            <Button variant="ghost" leftIcon={<ArrowLeft className="h-4 w-4" />} onClick={() => setOpen(null)}>
              All versions
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void back()}>
              Put this one back
            </Button>
          </>
        ) : undefined
      }
    >
      {error ? (
        <p role="alert" className="py-6 text-[15px]">
          {error}
        </p>
      ) : snap ? (
        <div aria-label="The note then" className="space-y-1.5 text-[16px] leading-relaxed">
          {snap.title && <p className="text-xl font-bold">{snap.title}</p>}
          {(snap.kind === "list" ? snap.items.map((item) => ({ item, block: undefined })) : bodyLines(snap.body_doc, snap.items)).map((l, i) =>
            l.item ? (
              <p key={i} className="flex items-center gap-2">
                <Tick done={l.item.checked} />
                <span className={l.item.checked ? "text-[var(--text-muted)] line-through" : undefined}>{l.item.text}</span>
              </p>
            ) : (
              <p key={i} className="min-h-[1.2em] whitespace-pre-wrap">
                {docText({ type: "doc", content: [l.block] })}
              </p>
            ),
          )}
          {!snap.title && !snap.items.length && !snap.body_doc && <p className="text-[var(--text-muted)]">It was empty.</p>}
        </div>
      ) : rows ? (
        rows.length ? (
          <ul className="-mx-2">
            {rows.map((r) => (
              <li key={r.id}>
                <button type="button" disabled={busy} onClick={() => void show(r)} className="flex min-h-14 w-full flex-col justify-center rounded-xl px-3 py-2 text-left hover:bg-[var(--hover)] focus-visible:bg-[var(--hover)] focus-visible:outline-none">
                  <span className="text-[15px] font-medium">
                    {momentOf(r.created_at)}
                    {r.made_by && r.made_by !== me && users[r.made_by] && <span className="font-normal text-[var(--text-muted)]"> before {users[r.made_by].username} changed it</span>}
                  </span>
                  <span className="w-full truncate text-[14px] text-[var(--text-muted)]">{[r.title, r.preview].filter(Boolean).join(": ") || WHY[r.reason]}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-6 text-[15px] text-[var(--text-muted)]">There are none yet. When this note is changed, how it was before is kept here.</p>
        )
      ) : (
        <p role="status" className="flex items-center gap-2 py-6 text-[15px] text-[var(--text-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Looking for them
        </p>
      )}
    </Sheet>
  );
}
