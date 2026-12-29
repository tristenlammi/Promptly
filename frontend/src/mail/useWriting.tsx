import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";

import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { mailApi, type DraftRow, type MailAccount, type ServerDraft, type ThreadRef } from "./api";
import { Composer, sentWords, type SentNow, type Shape } from "./Composer";
import { bringBackAsides, moveOldDrafts } from "./keeper";
import { answersOf, fromServer, type Start, type Writing } from "./starting";

/** Side by side along the bottom. With more, none of them has room. */
const MOST = 3;

/** Where a box you write in is shown now. The box itself moves, so nothing in it starts again. */
function Slot({ host }: { host: HTMLDivElement }) {
  const here = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    here.current?.appendChild(host);
  }, [host]);
  return <div ref={here} className="contents" />;
}

/** What you're writing: in the email it answers, in windows along the bottom, or over a phone's whole screen. */
export function useWriting({ phone, inline, open, accounts, onChanged }: {
  phone: boolean;
  /** An answer is written in the conversation, not in a window. */
  inline: boolean;
  open: ThreadRef | null;
  accounts: MailAccount[];
  /** Something was sent, or stopped. */
  onChanged: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const who = useAuthStore((s) => s.user?.id ?? "");
  const [all, setAll] = useState<Writing[]>([]);
  const [active, setActive] = useState<string | null>(null);
  // Taken out of their conversation, into a window.
  const [popped, setPopped] = useState<ReadonlySet<string>>(new Set());
  const now = useRef(all);
  now.current = all;
  const place = useRef({ phone, location, navigate });
  place.current = { phone, location, navigate };

  const kept = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["mail-drafts"] });
    void qc.invalidateQueries({ queryKey: ["mail-overview"] });
  }, [qc]);

  const drop = useCallback((key: string) => {
    setAll((v) => v.filter((w) => w.key !== key));
    setPopped((v) => (v.has(key) ? new Set([...v].filter((k) => k !== key)) : v));
    setActive((a) => (a === key ? null : a));
    // On a phone writing is a step of its own, so Back closes it. Closed another way: take the step back.
    const { phone: small, location: at, navigate: go } = place.current;
    if (small && (at.state as { mailWriting?: boolean } | null)?.mailWriting) go(-1);
  }, []);

  /** Start writing, or go back to what you'd started: one at a time for each email you answer. */
  const write = useCallback((start: Start) => {
    const answers = answersOf(start);
    const same = now.current.find((w) => (start.draft ? w.start.draft?.id === start.draft.id : !!answers && !start.html && answersOf(w.start) === answers && !!w.start.forward_of === !!start.forward_of));
    if (same) { setActive(same.key); return; }
    const { phone: small, location: at, navigate: go } = place.current;
    if (!small && now.current.length >= MOST) {
      toast.info("That's three on the go. Send or close one first.");
      return;
    }
    const next: Writing = { key: crypto.getRandomValues(new Uint32Array(2)).join("-"), start, host: Object.assign(document.createElement("div"), { className: "contents" }) };
    // A phone has room for one, and an email for one answer. The other is kept in Drafts as it closes.
    setAll((v) => [...(small ? [] : v.filter((w) => !answers || answersOf(w.start) !== answers)), next]);
    setActive(next.key);
    if (small && !(at.state as { mailWriting?: boolean } | null)?.mailWriting) go({ pathname: at.pathname, search: at.search }, { state: { ...(at.state as object | null), mailWriting: true } });
  }, []);

  const step = Boolean((location.state as { mailWriting?: boolean } | null)?.mailWriting);
  const wasStep = useRef(false);
  useEffect(() => {
    if (wasStep.current && !step && phone && now.current.length) { setAll([]); setActive(null); }
    wasStep.current = step;
  }, [step, phone]);

  const reopen = useCallback((d: ServerDraft) => write(fromServer(d)), [write]);

  /** One from the Drafts, also when it was started in another mail app. */
  const carryOn = useCallback(async (d: DraftRow) => {
    try {
      reopen(d.id ? await mailApi.getDraft(d.id) : await mailApi.carryOnDraft(d.message_id ?? ""));
      if (!d.id) kept();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't open that draft."));
      kept();
    }
  }, [reopen, kept]);

  /** Not sent after all: it opens again, as it was. */
  const takeBack = useCallback(async (id: string, show = true) => {
    try {
      const { draft_id } = await mailApi.undoSend(id);
      if (draft_id && show) reopen(await mailApi.getDraft(draft_id));
      else toast.success("Not sent. It's in Drafts.");
    } catch (e) {
      toast.error(apiErrorMessage(e, "Too late: that's already gone."));
    }
    kept();
    onChanged();
  }, [reopen, kept, onChanged]);

  const sent = useCallback((s: SentNow) => {
    kept();
    onChanged();
    const action = { label: "Undo", onClick: () => void takeBack(s.id) };
    if (s.later) { toast.success(sentWords(s), { action }); return; }
    // Undo is there for exactly as long as the email is held back.
    const shown = toast.info(sentWords(s), { duration: 0, action });
    window.setTimeout(() => { toast.dismiss(shown); onChanged(); }, s.undo_seconds * 1000);
  }, [kept, onChanged, takeBack]);

  // Words that never reached the server, and drafts from before they were kept there.
  const looked = useRef(false);
  useEffect(() => {
    if (looked.current || !who || accounts.length === 0) return;
    looked.current = true;
    void Promise.all([bringBackAsides(who), moveOldDrafts(accounts.map((a) => a.id))]).then(([a, b]) => { if (a + b) kept(); });
  }, [who, accounts, kept]);

  const inPlace = (w: Writing) => inline && !phone && !!open && !popped.has(w.key) && !!answersOf(w.start) && w.start.thread_key === open.key && w.start.account_id === open.account_id;
  // You've gone to another email: an answer written in the last one waits there, in Drafts.
  const openId = open ? `${open.account_id}/${open.key}` : "";
  const began = useRef(new Map<string, string>());
  useEffect(() => {
    const left = now.current.filter((w) => began.current.has(w.key) && began.current.get(w.key) !== openId && !popped.has(w.key));
    if (left.length) setAll((v) => v.filter((w) => !left.includes(w)));
  }, [openId, popped]);
  useEffect(() => {
    for (const w of all) if (inPlace(w)) began.current.set(w.key, openId);
  });

  const shapeOf = (w: Writing): Shape => (phone ? "page" : inPlace(w) ? "inline" : w.key === active ? "window" : "line");
  const boxes: ReactNode = all.map((w) => createPortal(
    <Composer
      start={w.start}
      accounts={accounts}
      shape={shapeOf(w)}
      onClose={() => drop(w.key)}
      onMinimise={() => setActive(null)}
      onExpand={() => setActive(w.key)}
      onPopOut={() => { setPopped((v) => new Set(v).add(w.key)); setActive(w.key); }}
      onSent={sent}
      onKept={kept}
      onReopen={reopen}
    />, w.host, w.key));
  const docked = all.filter((w) => !inPlace(w));
  return {
    write, carryOn, takeBack, boxes,
    /** Something is open that Esc should put away first. */
    window: !phone && docked.some((w) => w.key === active),
    putAway: () => setActive(null),
    busy: phone && all.length > 0,
    inEmail: all.filter(inPlace).map((w) => <Slot key={w.key} host={w.host} />),
    dock: docked.length > 0 && (phone
      ? <Slot key={docked[0].key} host={docked[0].host} />
      : <div className="em-dock">{docked.map((w) => <Slot key={w.key} host={w.host} />)}</div>),
  };
}
