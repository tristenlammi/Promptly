import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { IconButton } from "@/components/shared/IconButton";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { mailApi, type FailedSend, type MailAccount, type MailSettings, type OutgoingSend } from "./api";
import { whenWords } from "./later";

function Note({ bad = false, children, buttons }: { bad?: boolean; children: ReactNode; buttons?: ReactNode }) {
  return <div className="em-note" data-bad={bad || undefined} role={bad ? "alert" : "status"}><p>{children}</p>{buttons && <div>{buttons}</div>}</div>;
}

/** What needs you before your mail does: a mailbox that stopped, an email that didn't go. */
export function ListNotes({ accounts, failed, late = [], askSorting, onFix, onOpenDraft, onStop, onSorting }: {
  accounts: MailAccount[];
  failed: FailedSend[];
  /** Didn't go the first time; being tried again. */
  late?: OutgoingSend[];
  /** They haven't said yet whether AI may sort. */
  askSorting: boolean;
  onFix: (a: MailAccount) => void;
  onOpenDraft: (id: string) => void;
  onStop?: (id: string) => void;
  onSorting: () => void;
}) {
  const qc = useQueryClient();
  const settle = () => { for (const key of ["mail-overview", "mail-threads", "mail-drafts", "mail-conversation"]) void qc.invalidateQueries({ queryKey: [key] }); };
  const deal = useMutation({
    mutationFn: ({ id, again }: { id: string; again: boolean }) => (again ? mailApi.retrySend(id) : mailApi.dismissSend(id)),
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't do that.")),
    onSettled: settle,
  });
  const no = useMutation({
    mutationFn: () => mailApi.setSorting({}),
    onSuccess: (next: MailSettings) => qc.setQueryData(["mail-settings"], next),
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't save that.")),
  });
  return (
    <>
      {accounts.filter((a) => a.status === "error").map((a) => (
        <Note key={a.id} bad buttons={<button type="button" className="em-pill" onClick={() => onFix(a)}>Put it right</button>}>
          <b>{a.email}</b> {a.status_detail || "can't be reached just now."}
        </Note>
      ))}
      {failed.map((f) => (
        <Note key={f.id} bad buttons={(
          <>
            <button type="button" className="em-pill" disabled={deal.isPending} onClick={() => deal.mutate({ id: f.id, again: true })}>Try again</button>
            {f.draft_id
              ? <button type="button" className="em-pill" onClick={() => onOpenDraft(f.draft_id!)}>Open it</button>
              : <button type="button" className="em-pill" disabled={deal.isPending} onClick={() => deal.mutate({ id: f.id, again: false })}>Dismiss</button>}
          </>
        )}><b>{f.subject || "An email"}</b> wasn't sent. {f.error.replace(/^Couldn't send this message\.\s*/, "")}</Note>
      ))}
      {late.map((o) => (
        <Note key={o.id} buttons={o.can_undo && onStop ? <button type="button" className="em-pill" onClick={() => onStop(o.id)}>Stop it</button> : undefined}>
          <b>{o.subject || "An email"}</b> hasn't gone yet. {o.error}
        </Note>
      ))}
      {askSorting && (
        <div className="em-note">
          <p>May AI help sort your mail?</p>
          <div><button type="button" className="em-pill" onClick={onSorting}>Tell me more</button><IconButton label="No, thanks" icon={X} disabled={no.isPending} onClick={() => no.mutate()} /></div>
        </div>
      )}
    </>
  );
}

/** In Sent: one that hasn't gone yet, with the seconds left to stop it. */
export function OnItsWay({ send, onUndo }: { send: OutgoingSend; onUndo: () => void }) {
  const left = () => Math.ceil((new Date(send.send_at).getTime() - Date.now()) / 1000);
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    if (send.later) return;
    const t = window.setInterval(() => setSeconds(left()), 500);
    return () => window.clearInterval(t);
  }, [send.send_at, send.later]); // eslint-disable-line react-hooks/exhaustive-deps
  const words = send.later ? `Goes ${whenWords(new Date(send.send_at))}` : send.error ? `${send.error} Trying again soon.` : send.can_undo && seconds > 0 ? `Goes in ${seconds} s` : "Sending…";
  return (
    <div className="em-way" role="listitem">
      <span className="em-bi">{send.later ? null : <Loader2 size={18} className="animate-spin" aria-hidden />}</span>
      <span className="em-bt"><b>{send.subject || "No subject"}</b><span>{send.to.join(", ")}</span></span>
      <span className="em-bn">{words}</span>
      {send.can_undo && <button type="button" className="em-pill" onClick={onUndo}>{send.later ? "Stop" : "Undo"}</button>}
    </div>
  );
}
