import { useQueryClient } from "@tanstack/react-query";
import { Forward, Loader2, Paperclip, Reply, ReplyAll } from "lucide-react";
import { useState } from "react";
import { Link as RouterLink } from "react-router-dom";

import { MenuButton } from "@/components/shared/Menu";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { mailApi, shortWhen, type InviteAnswer, type MailInvite, type Message } from "./api";
import { AttachmentViewer, DownloadButton, SaveToFiles, useSavedAttachments } from "./AttachmentViewer";
import { Face, shownName, type People } from "./Face";
import { MessageBody } from "./MessageBody";

function inviteWhen(i: MailInvite): string {
  if (i.all_day) {
    const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
    return i.end && i.end !== i.start ? `${day(i.start)} to ${day(i.end)}` : `${day(i.start)}, all day`;
  }
  const start = new Date(i.start);
  const words = start.toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  return i.end ? `${words} to ${new Date(i.end).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : words;
}

/** An invitation, answered here: it goes in your calendar and the organiser gets told. */
function InviteCard({ message }: { message: Message }) {
  const invite = message.invite!;
  const qc = useQueryClient();
  const [answer, setAnswer] = useState<InviteAnswer | null>(invite.answer);
  const [eventUrl, setEventUrl] = useState(invite.event_url);
  const [busy, setBusy] = useState(false);
  const say = async (next: InviteAnswer) => {
    setBusy(true);
    try {
      const got = await mailApi.rsvp(message.id, next);
      setAnswer(got.answer);
      setEventUrl(got.event_url);
      toast.success(next === "declined" ? "Declined." : `Added to your calendar${got.told_organiser ? " and the organiser's been told" : ""}.`);
      void qc.invalidateQueries({ queryKey: ["mail-conversation"] });
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't answer that."));
    } finally {
      setBusy(false);
    }
  };
  const button = (value: InviteAnswer, label: string) => (
    <button key={value} type="button" className="em-pill" disabled={busy} aria-pressed={answer === value} onClick={() => void say(value)}>{label}</button>
  );
  const replied = invite.method === "REPLY" ? invite.attendees.find((a) => a.said) : undefined;
  return (
    <div className="mb-4 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 text-[15px]">
      <p className={`font-semibold text-[var(--text)] ${invite.cancelled ? "line-through" : ""}`}>{invite.title}</p>
      <p className="text-sm text-[var(--text-muted)]">{inviteWhen(invite)}{invite.location ? `, ${invite.location}` : ""}</p>
      {invite.organizer && invite.method !== "REPLY" && <p className="text-sm text-[var(--text-muted)]">From {invite.organizer.name || invite.organizer.addr}</p>}
      {!invite.zone_sure && <p className="mt-1 text-sm text-[var(--text-muted)]">The invite's time zone isn't clear, so check the time.</p>}
      {invite.repeats && !invite.cancelled && invite.method !== "REPLY" && <p className="mt-1 text-sm text-[var(--text-muted)]">This repeats. Only the first date goes in your calendar for now.</p>}
      {replied ? (
        <p className="mt-2 text-sm text-[var(--text)]">{replied.name || replied.addr} said {replied.said === "going" ? "yes" : replied.said === "maybe" ? "maybe" : "no"}.</p>
      ) : invite.cancelled ? (
        <div className="mt-2 flex items-center gap-3 text-sm">
          <span className="font-medium text-[var(--danger-ink)]">Cancelled</span>
          {eventUrl && <button type="button" disabled={busy} onClick={() => void mailApi.removeCancelled(message.id).then(() => setEventUrl(null))} className="font-medium underline decoration-[var(--highlight)] underline-offset-4">Remove from my calendar</button>}
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {button("going", "Yes")}{button("maybe", "Maybe")}{button("declined", "No")}
          {eventUrl && <RouterLink to={eventUrl} className="ml-1 text-sm font-medium underline decoration-[var(--highlight)] underline-offset-4">Open in Calendar</RouterLink>}
        </div>
      )}
    </div>
  );
}

/** A reply that couldn't go: why, and a way to send it again or let it go. */
function NotSent({ outboxId, error }: { outboxId: string; error: string }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = async (what: "retry" | "dismiss") => {
    setBusy(true);
    try {
      await (what === "retry" ? mailApi.retrySend(outboxId) : mailApi.dismissSend(outboxId));
      await qc.invalidateQueries({ queryKey: ["mail-conversation"] });
      void qc.invalidateQueries({ queryKey: ["mail-overview"] });
    } catch (e) {
      toast.error(apiErrorMessage(e, what === "retry" ? "Couldn't try that again." : "Couldn't remove that."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-2xl bg-[var(--danger-soft)] px-4 py-3 text-[15px]">
      <span className="min-w-0 flex-1">{error || "This reply couldn't be sent."}</span>
      <button type="button" disabled={busy} onClick={() => void run("retry")} className="em-pill">Try again</button>
      <button type="button" disabled={busy} onClick={() => void run("dismiss")} className="em-pill">Remove</button>
    </div>
  );
}

/** One email in a conversation: a line when it's closed, the whole of it when it's open. */
export function MessageCard({ message, people, isMine, startOpen, fresh, onReply, onForward, replyAll }: { message: Message; people: People; isMine: (addr: string) => boolean; startOpen: boolean; fresh: boolean; onReply?: (all: boolean) => void; onForward?: () => void; replyAll?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const [details, setDetails] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  const files = useSavedAttachments(message.id);
  const outgoing = message.outgoing;
  const own = isMine(message.from.addr);
  const failed = outgoing?.status === "failed";
  const name = own ? "You" : shownName(message.from, people);
  const fullDate = new Date(message.at).toLocaleString([], { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" });
  const to = message.to.map((p) => (isMine(p.addr) ? "you" : shownName(p, people))).join(", ") || "you";
  // Which of your addresses, where there's room to say it.
  const where = !own && message.to.length === 1 && isMine(message.to[0].addr) ? message.to[0].addr : "";
  const line = (list: { name: string; addr: string }[]) => list.map((p) => (p.name ? `${p.name} <${p.addr}>` : p.addr)).join(", ");
  return (
    <article className="em-msg" data-new={fresh || undefined} data-message={message.id} aria-label={`From ${name}, ${fullDate}`}>
      <div className="em-mh">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <Face person={message.from} people={people} own={own} />
          <span className="em-mw">
            <b>{name}</b>
            <span>{open ? <>to {to}{where && <i className="em-where"> at {where}</i>}</> : message.text.slice(0, 160)}</span>
          </span>
        </button>
        {outgoing
          ? <span role="status" className="em-mt inline-flex items-center gap-1.5">{!failed && <Loader2 size={14} className="animate-spin" />}{failed ? "Not sent" : "Sending…"}</span>
          : <button type="button" className="em-mt" aria-expanded={details} title={fullDate} aria-label={`${fullDate}. Show who it went to`} onClick={() => setDetails((v) => !v)}>{shortWhen(message.at)}</button>}
        {open && onReply && (
          <MenuButton label="This email" items={[
            { label: "Reply", icon: Reply, onSelect: () => onReply(false) },
            replyAll && { label: "Reply to all", icon: ReplyAll, onSelect: () => onReply(true) },
            onForward && { label: "Forward", icon: Forward, onSelect: onForward },
          ]} />
        )}
      </div>
      {failed && outgoing && <NotSent outboxId={outgoing.id} error={outgoing.error} />}
      {details && (
        <dl className="em-details">
          <div>From {line([message.from])}</div>
          <div>To {line(message.to) || "you"}</div>
          {message.cc.length > 0 && <div>Cc {line(message.cc)}</div>}
          <div>{fullDate}</div>
        </dl>
      )}
      {open && (
        <div className="em-mb">
          {message.invite && <InviteCard message={message} />}
          <MessageBody html={message.html} text={message.text} subject={message.subject} remoteImages={message.remote_images} clipped={message.html_clipped} />
          {message.attachments.length > 0 && (
            <div className="em-att">
              {message.attachments.map((a, i) => (
                <span key={a.part}>
                  <button type="button" onClick={() => setViewing(i)} title={`Open ${a.name}`}><Paperclip size={16} className="shrink-0 text-[var(--text-muted)]" aria-hidden /><span className="truncate">{a.name}</span></button>
                  <DownloadButton messageId={message.id} part={a.part} name={a.name} size="h-4 w-4" className="flex h-10 w-9 shrink-0 items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)]" doneClassName="!text-[var(--success-ink)]" />
                  <SaveToFiles saved={files.saved.has(a.part)} saving={files.saving.has(a.part)} onSave={() => void files.save(a.part)} name={a.name} size="h-4 w-4" className="mr-1 h-10 w-9" />
                </span>
              ))}
            </div>
          )}
        </div>
      )}
      {viewing !== null && <AttachmentViewer messageId={message.id} attachments={message.attachments} start={viewing} saved={files.saved} saving={files.saving} onSave={(part) => void files.save(part)} onClose={() => setViewing(null)} />}
    </article>
  );
}

