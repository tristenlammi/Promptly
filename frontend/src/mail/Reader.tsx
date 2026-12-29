import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, BellRing, Ban, CalendarPlus, Check, CheckSquare, ChevronDown, ChevronUp, Clock, Forward, Hourglass, Inbox, ListFilter, MailOpen, Paperclip, Phone, Reply, ReplyAll, Share2, ShieldAlert, ShieldCheck, Sparkles, Star, Tag, Trash2, Undo2, UserPlus, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link as RouterLink, useNavigate } from "react-router-dom";

import { useAskPage } from "@/components/ask/context";
import { ask } from "@/components/ask/state";
import { ShareWaysSheet } from "@/components/share/ShareWaysSheet";
import { IconButton } from "@/components/shared/IconButton";
import { MenuButton, type MenuItem } from "@/components/shared/Menu";
import { SkeletonMessages } from "@/components/shared/Skeleton";
import { ErrorState } from "@/components/shared/Callout";
import { Button } from "@/components/shared/Button";
import { sendInRooms } from "@/rooms/incomingShare";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { AliasNotes, replyAlias, sendAsNote, useThreadAliases } from "./Aliases";
import { mailApi, personName, subjectOf, type Conversation, type DraftRow, type Fact, type MailKind, type MailLabel, type Message, type Person, type ThreadAction, type ThreadRef } from "./api";
import { askMail } from "./ask";
import { shownName, type People } from "./Face";
import { LabelPill, type LabelTarget } from "./Labels";
import { daysAgo, whenWords } from "./later";
import { MessageCard } from "./MessageCard";
import { asParagraphs, nudge, type Start } from "./starting";

/** Something to write as soon as the email is here: from a notification, Chat, or "Ask again". */
export type Intent = { kind: "reply" } | { kind: "nudge" } | { kind: "words"; text: string };

const FACT: Record<Fact["kind"], { icon: LucideIcon; add: string; done: string }> = {
  event: { icon: CalendarPlus, add: "Add", done: "In Calendar" },
  task: { icon: BellRing, add: "Remind me", done: "In Tasks" },
  phone: { icon: Phone, add: "Save", done: "In Contacts" },
  file: { icon: Paperclip, add: "Save", done: "In Files" },
};

/** Dates, bills, numbers and files in this email: one tap keeps it, another takes it back. */
function Facts({ at, facts }: { at: ThreadRef; facts: Fact[] }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [all, setAll] = useState(false);
  const change = (key: string, next: Partial<Fact>) => qc.setQueryData<Conversation>(["mail-conversation", at.account_id, at.key], (old) => (old && { ...old, facts: old.facts.map((f) => (f.key === key ? { ...f, ...next } : f)) }));
  const tap = async (f: Fact) => {
    if (busy.has(f.key)) return;
    setBusy((v) => new Set(v).add(f.key));
    try {
      if (f.done && f.id) {
        await mailApi.takeFactBack(f.id);
        change(f.key, { done: false, id: null, url: null });
      } else {
        const got = await mailApi.takeFact(at.account_id, at.key, f.key);
        change(f.key, { done: true, id: got.id, url: got.url });
      }
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't do that."));
    } finally {
      setBusy((v) => new Set([...v].filter((k) => k !== f.key)));
    }
  };
  if (facts.length === 0) return null;
  const shown = all || facts.length <= 4 ? facts : facts.slice(0, 3);
  return (
    <ul className="em-facts" aria-label="Worth keeping">
      {shown.map((f) => {
        const { icon: Icon, add, done } = FACT[f.kind];
        return (
          <li key={f.key}>
            <Icon size={18} aria-hidden />
            {f.done && f.url ? <RouterLink to={f.url}>{f.words}</RouterLink> : <span>{f.words}</span>}
            {f.done && <em role="status"><Check size={15} strokeWidth={2.5} aria-hidden />{done}</em>}
            {f.done
              ? <IconButton label={`Undo: ${f.words}`} icon={Undo2} disabled={busy.has(f.key)} onClick={() => void tap(f)} />
              : <button type="button" className="em-pill" disabled={busy.has(f.key)} aria-label={`${add}: ${f.words}`} onClick={() => void tap(f)}>{add}</button>}
          </li>
        );
      })}
      {shown.length < facts.length && <li><button type="button" className="text-left text-[var(--text-muted)]" style={{ minHeight: 40 }} onClick={() => setAll(true)}>{facts.length - shown.length} more</button></li>}
    </ul>
  );
}

const KINDS: { kind: MailKind; label: string }[] = [{ kind: "person", label: "A person" }, { kind: "news", label: "A newsletter" }, { kind: "receipt", label: "Receipts and orders" }, { kind: "other", label: "Something else" }];

export interface ReaderDoes {
  back: () => void;
  prev?: () => void;
  next?: () => void;
  done: () => void;
  later: (until?: string | null) => void;
  remove: () => void;
  spam: () => void;
  inbox: () => void;
  comeBack: () => void;
  act: (a: ThreadAction) => void;
  label: (t: LabelTarget) => void;
  rule: (t: LabelTarget) => void;
  event: (subject: string) => void;
  remind: (subject: string) => void;
  stop: (from: Person) => void;
  write: (s: Start) => void;
  carryOn: (d: DraftRow) => void;
  seen: () => void;
}

/** One conversation, open. */
export function Reader({ open, shape, labels, mine, intent, onIntent, newestLast, writing, does }: {
  open: ThreadRef;
  /** "over": it covers the whole list, on a computer. */
  shape: "phone" | "beside" | "over";
  labels: MailLabel[];
  /** Your own addresses, in small letters. */
  mine: string[];
  intent: Intent | null;
  onIntent: () => void;
  /** The newest email is at the bottom, and the reply under it. Otherwise both are at the top. */
  newestLast: boolean;
  /** What you're writing in this conversation. */
  writing: ReactNode[];
  does: ReaderDoes;
}) {
  const phone = shape === "phone";
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["mail-conversation", open.account_id, open.key],
    queryFn: () => mailApi.conversation(open.account_id, open.key),
    // A reply on its way: look again soon, so it settles into the conversation as sent.
    refetchInterval: (q) => (q.state.data?.messages.some((m) => m.outgoing && m.outgoing.status !== "failed") ? 3000 : false),
  });
  // An answer you started before, here or on another device.
  const { data: drafts, isError: noDrafts } = useQuery({ queryKey: ["mail-drafts", undefined], queryFn: () => mailApi.drafts() });
  const draft = drafts?.find((d) => d.id && d.reply && !d.going && d.account_id === open.account_id && d.thread_key === open.key);
  const aliasInfo = useThreadAliases(open.account_id, open.key);
  useAskPage(askMail({ ...open, subject: data?.subject }));

  const marked = useRef(false);
  useEffect(() => {
    if (!data || marked.current || data.messages.every((m) => m.seen)) return;
    marked.current = true;
    void mailApi.act(open.account_id, open.key, "read").then(does.seen).catch(() => undefined);
  }, [data, open, does]);

  const everyone = useMemo(() => [...new Set((data?.messages ?? []).flatMap((m) => [m.from, ...m.to.slice(0, 6)]).map((p) => p.addr.toLowerCase()))].filter(Boolean).sort(), [data]);
  const { data: people = {} as People } = useQuery({ queryKey: ["mail-known-people", everyone], queryFn: () => mailApi.knownPeople(everyone), enabled: everyone.length > 0, staleTime: 5 * 60_000 });

  // Which emails were here when you opened it: one that comes in after that drops in.
  const first = useRef<ReadonlySet<string> | null>(null);
  if (data && !first.current) first.current = new Set(data.messages.map((m) => m.id));

  // Newest at the bottom: start there, or at the first one you haven't read.
  const scroller = useRef<HTMLDivElement>(null);
  const placed = useRef(false);
  useEffect(() => {
    if (!data || placed.current) return;
    placed.current = true;
    if (!newestLast || data.messages.length < 2) return;
    const from = data.messages.find((m) => !m.seen && !m.outgoing) ?? data.messages.findLast((m) => !m.outgoing);
    const box = scroller.current;
    const at = from && box?.querySelector(`[data-message="${CSS.escape(from.id)}"]`);
    if (box && at) box.scrollTop += at.getBoundingClientRect().top - box.getBoundingClientRect().top - 8;
  }, [data, newestLast]);
  const [showAll, setShowAll] = useState(false);
  const [sharing, setSharing] = useState(false);

  // ---- who and what, once it's here

  // What a reply answers: the newest email that's really in the mailbox, not one still on its way.
  const last = data ? data.messages.findLast((m) => !m.outgoing) ?? data.messages[data.messages.length - 1] : null;
  const isMine = (addr: string) => mine.includes(addr.toLowerCase());
  const others = (list: Person[]) => list.map((p) => p.addr).filter((a) => a && !isMine(a));
  // Replying to your own message means writing to whoever you sent it to.
  const whoTo = (m: Message) => {
    const to = isMine(m.from.addr) ? others(m.to) : [m.reply_to || m.from.addr];
    return { to, rest: [...new Set([...others(m.to), ...others(m.cc)])].filter((a) => !to.includes(a)) };
  };
  const partner = last ? shownName(isMine(last.from.addr) && last.to[0] ? last.to[0] : last.from, people) : "";
  const viaAlias = data ? replyAlias(aliasInfo, data.messages.map((m) => m.id)) : null;
  const reply = (m: Message, everybody = false, html?: string) => {
    if (!data) return;
    const who = whoTo(m);
    does.write({
      account_id: open.account_id, to: who.to.join(", "), cc: everybody ? who.rest.join(", ") : "", subject: /^re:/i.test(data.subject) ? data.subject : `Re: ${data.subject}`, reply_to: m.id, thread_key: open.key, html,
      name: shownName(isMine(m.from.addr) && m.to[0] ? m.to[0] : m.from, people),
      quoting: "The email you're answering goes below this.",
      ...(viaAlias && viaAlias.send_as !== "refused" ? { from_alias: viaAlias.address, from_alias_note: sendAsNote(viaAlias.send_as, viaAlias.send_as_text) } : {}),
    });
  };
  const forward = (m: Message) => data && does.write({
    account_id: open.account_id, to: "", subject: /^fwd?:/i.test(data.subject) ? data.subject : `Fwd: ${data.subject}`, forward_of: m.id, thread_key: open.key,
    quoting: m.attachments.length ? `The email and its ${m.attachments.length === 1 ? "file" : `${m.attachments.length} files`} go below this.` : "The email goes below this.",
  });
  const answer = () => (draft ? does.carryOn(draft) : last && reply(last));

  // From a notification, Chat or "Ask again": ready to check and send, never sent by itself.
  useEffect(() => {
    if (!data || !last || !intent || (!drafts && !noDrafts)) return;
    onIntent();
    if (intent.kind === "reply") answer();
    else if (intent.kind === "words") reply(last, false, asParagraphs(intent.text));
    else reply(last, false, nudge(personName(isMine(last.from.addr) && last.to[0] ? last.to[0] : last.from)));
  }, [data, intent, drafts, noDrafts]); // eslint-disable-line react-hooks/exhaustive-deps

  const starred = !!data?.messages.some((m) => m.starred);
  const sender = data?.messages.findLast((m) => !m.outgoing && !isMine(m.from.addr))?.from;
  const target = (): LabelTarget => ({ account_id: open.account_id, key: open.key, from: sender ?? data!.messages[0].from, subject: data!.subject, labels: data!.labels });
  const places = data?.places ?? [];
  const putAway = !!data && !places.includes("inbox") && data.labels.length === 0;
  const isSpam = places.includes("spam");
  const inTrash = places.includes("trash") && !places.includes("inbox");

  // r, a, f and the others, as people know them. e, l and Delete are the list's: they work there too.
  const keys = useRef<Record<string, (() => void) | undefined>>({});
  keys.current = data && last ? {
    r: answer,
    a: () => reply(last, true),
    f: () => forward(last),
    s: () => does.act(starred ? "unstar" : "star"),
    u: () => { does.act("unread"); does.back(); },
    v: () => does.label(target()),
  } : {};
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable], [data-mail-composer]")) return;
      if (document.querySelector('[role="menu"], [role="dialog"]')) return;
      const run = keys.current[e.key];
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const back = shape !== "beside" && <IconButton label="Back to the list" shortcut={phone ? undefined : "Esc"} icon={ArrowLeft} onClick={does.back} />;
  if (!data || !last) {
    return (
      <>
        <div className="em-rtop">{back}</div>
        <div className="em-scroll em-rs"><div className="em-col">{isLoading ? <SkeletonMessages /> : isError && <ErrorState><p>This email couldn't be opened just now.</p><Button className="mt-3" onClick={() => void refetch()}>Try again</Button></ErrorState>}</div></div>
      </>
    );
  }

  // ---- the ⋯ menu

  const gist = (data.summary || last.text || "").trim();
  const shareWords = async () => {
    const words = `${data.subject || "No subject"}\nFrom ${personName(last.from)}, ${new Date(last.at).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })}\n\n${gist.replace(/\s+\n/g, "\n").slice(0, 1200)}`;
    if (typeof navigator.share === "function") {
      try { await navigator.share({ title: data.subject, text: words }); return; } catch (e) { if (e instanceof DOMException && e.name === "AbortError") return; }
    }
    try { await navigator.clipboard.writeText(words); toast.success("Copied. Paste it into a message."); } catch { toast.error("Couldn't copy that."); }
  };
  // Into a Rooms conversation, as a draft you can trim before sending. The link is to
  // your own mailbox, so it opens for you and nobody else.
  const shareInRooms = () => {
    const flat = gist.replace(/\s+/g, " ");
    const piece = flat.length > 500 ? `${flat.slice(0, 500).replace(/\s+\S*$/, "")}…` : flat;
    sendInRooms(navigate, { text: [
      `**${(data.subject || "No subject").replace(/\*/g, "")}**`,
      `Email from ${personName(last.from)}, ${new Date(last.at).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })}`,
      ...(piece ? ["", `> ${piece}`] : []), "",
      `[Open the email](/mail?open=${open.account_id}/${encodeURIComponent(open.key)}) (opens only for me)`,
    ].join("\n") });
  };
  const addSender = () => sender && void mailApi.addContact(sender.name, sender.addr)
    .then(() => { toast.success(`${sender.name || sender.addr} is in your Contacts`); void qc.invalidateQueries({ queryKey: ["mail-known-people"] }); })
    .catch((e) => toast.error(apiErrorMessage(e, "Couldn't add that contact.")));
  const putRight = (kind: MailKind) => {
    if (!sender) return;
    const before = data.kind;
    const settle = () => { for (const key of ["mail-threads", "mail-overview", "mail-conversation"]) void qc.invalidateQueries({ queryKey: [key] }); };
    void mailApi.setSender(sender.addr, kind).then(() => {
      settle();
      toast.success(`Got it. ${sender.name || sender.addr} goes there from now on.`, { action: { label: "Undo", onClick: () => void mailApi.setSender(sender.addr, before ?? "other", true).then(settle).catch(() => undefined) } });
    }).catch((e) => toast.error(apiErrorMessage(e, "Couldn't change that.")));
  };
  const more: MenuItem[] = [
    phone && whoTo(last).rest.length > 0 && { label: "Reply to all", icon: ReplyAll, onSelect: () => reply(last, true) },
    { label: "Ask about this email", icon: Sparkles, onSelect: () => ask() },
    { label: starred ? "Remove star" : "Star", icon: Star, hint: phone ? undefined : "s", onSelect: () => does.act(starred ? "unstar" : "star") },
    { label: "Mark as unread", icon: MailOpen, hint: phone ? undefined : "u", onSelect: () => { does.act("unread"); does.back(); } },
    data.waiting && { label: "No answer needed", icon: Check, onSelect: () => does.act("no_reply") },
    { type: "divider" },
    { label: "Add to calendar", icon: CalendarPlus, onSelect: () => does.event(data.subject) },
    { label: "Remind me", icon: CheckSquare, onSelect: () => does.remind(data.subject) },
    !!sender && !people[sender.addr.toLowerCase()] && { label: "Add to Contacts", icon: UserPlus, onSelect: addSender },
    { label: "Share", icon: Share2, onSelect: () => setSharing(true) },
    { type: "divider" },
    { label: "Move to a label", icon: Tag, hint: phone ? undefined : "v", onSelect: () => does.label(target()) },
    { label: "Make a rule", icon: ListFilter, onSelect: () => does.rule(target()) },
    putAway && !isSpam && { label: "Back to the inbox", icon: Inbox, onSelect: does.inbox },
    !isSpam && data.can_stop && sender && { label: "Stop these", icon: Ban, onSelect: () => does.stop(sender) },
    !isSpam && sender && { label: "It's spam", icon: ShieldAlert, onSelect: does.spam },
    ...(sender && !isSpam ? [{ type: "label", label: "This sender is" } as MenuItem, ...KINDS.map((k): MenuItem => ({ label: k.label, checked: data.kind === k.kind, onSelect: () => putRight(k.kind) }))] : []),
  ];

  // ---- the emails

  // A long conversation you've already read: the first and the newest, the rest a tap away.
  // A reply still on its way is never tucked away.
  const settled = data.messages.filter((m) => !m.outgoing);
  const middle = settled.slice(1, -1);
  const tucked = !showAll && middle.length >= 2 && middle.every((m) => m.seen);
  const shown = tucked ? [settled[0], last, ...data.messages.filter((m) => m.outgoing)] : data.messages;
  const earlier = <button key="earlier" type="button" className="em-earlier" onClick={() => setShowAll(true)}><span><ChevronDown size={16} aria-hidden /></span>{middle.length} emails in between</button>;
  const cards = (newestLast ? shown : [...shown].reverse()).flatMap((m) => {
    const card = <MessageCard key={m.id} message={m} people={people} isMine={isMine} fresh={!first.current?.has(m.id)} startOpen={m === last || !m.seen || !!m.outgoing} onReply={m.outgoing ? undefined : (all) => reply(m, all)} onForward={m.outgoing ? undefined : () => forward(m)} replyAll={whoTo(m).rest.length > 0} />;
    if (!tucked || m !== settled[0]) return [card];
    return newestLast ? [card, earlier] : [earlier, card];
  });
  // On a phone the bar at the bottom has these.
  const answering = writing.length > 0 ? writing : !phone && !isSpam && (
    <div className="em-replyline">
      <button type="button" className="em-say" data-testid="mail-reply-here" onClick={answer}><Reply size={18} aria-hidden /><span>{draft ? `Go on with your answer to ${partner}` : `Reply to ${partner}`}</span></button>
      {whoTo(last).rest.length > 0 && <IconButton label="Reply to all" shortcut="a" icon={ReplyAll} onClick={() => reply(last, true)} />}
      <IconButton label="Forward" shortcut="f" icon={Forward} onClick={() => forward(last)} />
    </div>
  );
  const starters = !draft && !isSpam && writing.length === 0 && data.starters.length > 0 && (
    <div className="em-starters" role="group" aria-label="Short answers to start from">
      {data.starters.map((s) => <button key={s} type="button" className="em-pill" onClick={() => reply(last, false, asParagraphs(s))}>{s}</button>)}
    </div>
  );
  const respond = <>{answering}{starters}</>;
  const mineLabels = labels.filter((l) => data.labels.includes(l.id));
  return (
    <>
      <div className="em-rtop">
        {back}
        <span className="flex-1" />
        {!phone && (
          <>
            {isSpam ? <button type="button" className="em-ab" onClick={does.inbox}><ShieldCheck size={18} aria-hidden />Not spam</button>
              : inTrash || putAway ? <button type="button" className="em-ab" onClick={does.inbox}><Inbox size={18} aria-hidden />Back to the inbox</button>
                : <button type="button" className="em-ab" title="Done (e)" onClick={does.done}><Check size={18} aria-hidden />Done</button>}
            {!isSpam && !inTrash && <button type="button" className="em-ab" title="Later (l)" onClick={() => does.later(data.snoozed_until)}><Clock size={18} aria-hidden />Later</button>}
            {!inTrash && <button type="button" className="em-ab" title="Delete (#)" onClick={does.remove}><Trash2 size={18} aria-hidden />Delete</button>}
          </>
        )}
        {shape === "over" && <><IconButton label="The one before" shortcut="k" icon={ChevronUp} disabled={!does.prev} onClick={does.prev} /><IconButton label="The next one" shortcut="j" icon={ChevronDown} disabled={!does.next} onClick={does.next} /></>}
        <MenuButton label="More" items={more} />
      </div>
      <div ref={scroller} className="em-scroll em-rs promptly-scroll">
        <div className="em-col" key={open.key}>
          <h2>{subjectOf(data.subject)}</h2>
          <div className="em-top3">
            {data.summary && <p className="em-line"><Sparkles size={18} aria-hidden /><span>{data.summary}</span></p>}
            {data.snoozed_until && <p className="em-line"><Clock size={18} aria-hidden /><span>Comes back {whenWords(new Date(data.snoozed_until))}</span><button type="button" onClick={does.comeBack}>Bring it back now</button></p>}
            {data.owed && !data.snoozed_until && <p className="em-line"><Hourglass size={18} aria-hidden /><span>You wrote this {daysAgo(last.at)} and haven't heard back.</span><button type="button" onClick={() => reply(last, false, nudge(personName(last.to[0] ?? last.from)))}>Ask again</button></p>}
            <AliasNotes info={aliasInfo} accountId={open.account_id} threadKey={open.key} />
            {mineLabels.length > 0 && <div className="flex flex-wrap gap-1.5">{mineLabels.map((l) => <LabelPill key={l.id} label={l} />)}</div>}
            {!newestLast && respond}
            {!isSpam && <Facts at={open} facts={data.facts} />}
          </div>
          {cards}
          {newestLast && <div className="em-top3 mt-4">{respond}</div>}
        </div>
      </div>
      {phone && (
        <div className="em-bar em-acts" role="toolbar" aria-label="This email">
          {isSpam || inTrash || putAway
            ? <button type="button" onClick={does.inbox}>{isSpam ? <ShieldCheck size={20} aria-hidden /> : <Inbox size={20} aria-hidden />}{isSpam ? "Not spam" : "To inbox"}</button>
            : <button type="button" onClick={does.done}><Check size={20} aria-hidden />Done</button>}
          {!isSpam && !inTrash && <button type="button" onClick={() => does.later(data.snoozed_until)}><Clock size={20} aria-hidden />Later</button>}
          {!inTrash && <button type="button" onClick={does.remove}><Trash2 size={20} aria-hidden />Delete</button>}
          {!isSpam && <button type="button" onClick={() => forward(last)}><Forward size={20} aria-hidden />Forward</button>}
          {!isSpam && <button type="button" className="em-send" onClick={answer}><Reply size={18} aria-hidden />{draft ? "Go on" : "Reply"}</button>}
        </div>
      )}
      <ShareWaysSheet open={sharing} onClose={() => setSharing(false)} title="Share this email" what={data.subject || "No subject"} onRooms={shareInRooms} onOther={() => void shareWords()} />
    </>
  );
}
