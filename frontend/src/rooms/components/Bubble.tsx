/**
 * One message in the chat. What you can do with it sits behind three
 * gestures (``Feed`` listens for them): swipe to answer, double-tap for a
 * heart, hold to lift it. Next to a mouse there's a button; from the keyboard
 * Enter does the same.
 */
import { AlertCircle, Pin, RotateCw, SmilePlus, Sparkles } from "lucide-react";
import { memo, useRef, useState, type ReactNode } from "react";

import type { ShareKind } from "@/api/crossapp";
import { outOf } from "@/api/roomApps";
import { gifOf, liveOf, placeOf, pollOf, previewOf, roomsApi, voiceOf, type Message, type RoomUser } from "@/api/rooms";
import { callMetaOf, CallLine } from "@/rtc/call/ui/CallLine";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { toggleReaction } from "../actions";
import { Outgoing } from "../apps/Outgoing";
import { rightsIn } from "../apps/model";
import { shortName } from "../cache";
import { nameList, saidWords } from "../chats";
import { EmojiGlyph } from "../customEmoji";
import { fullDate, timeOf } from "../format";
import type { PendingMessage } from "../store";
import type { MessageCtx } from "./ctx";
import { LibraryGifView } from "./GifViews";
import { LinkPreviewCard } from "./LinkPreviewCard";
import { MessageBody } from "./MessageBody";
import { Files, isImage, isVideo, LocalPictures, Pictures, RemovedFiles } from "./Pictures";
import { PlanCard } from "./Plan";
import { PollCard } from "./Poll";
import { ShareCard } from "./ShareCard";
import { UserAvatar } from "./ui";
import { VoiceMessage, VoicePending } from "./VoiceMessage";
import { LiveCard, PlaceCard } from "./Where";

/** A "Send to…" card's ``meta.share``, if this message is one. */
export function shareOf(m: Message): { kind: string; label?: string; has_note: boolean } | null {
  const s = m.meta?.share as { kind?: unknown; label?: unknown; has_note?: unknown } | undefined;
  return s && typeof s === "object" && typeof s.kind === "string" ? { kind: s.kind, label: typeof s.label === "string" ? s.label : undefined, has_note: s.has_note === true } : null;
}

export const eventOf = (m: Message) => (typeof m.meta?.event_id === "string" ? m.meta.event_id : null);

/** Words of your own you can still change. */
export function canChange(m: Message, meId: string): boolean {
  if (m.kind !== "user" || m.author_id !== meId || m.deleted || !m.body) return false;
  if (eventOf(m) || m.meta?.event_reminder || voiceOf(m) || pollOf(m) || liveOf(m) || m.meta?.forwarded) return false;
  return (!shareOf(m) || shareOf(m)!.has_note) && (!placeOf(m) || placeOf(m)!.has_note) && (!gifOf(m) || gifOf(m)!.has_note);
}

/** The words of it, apart from what the card already says. */
export function noteOf(m: Message): string {
  const special = shareOf(m) ?? placeOf(m) ?? gifOf(m);
  if (special) return special.has_note ? m.body : "";
  return eventOf(m) || voiceOf(m) || pollOf(m) || liveOf(m) ? "" : m.body;
}

/** One to three emoji and nothing else: drawn large, without a bubble. */
const ONLY_EMOJI = /^(?:\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])?(?:\u200D\p{Extended_Pictographic}\uFE0F?[\u{1F3FB}-\u{1F3FF}]?)*\s?){1,3}$/u;

function Words({ body, ctx }: { body: string; ctx: MessageCtx }) {
  return ONLY_EMOJI.test(body.trim()) ? (
    <p className="rm-only-emoji">{body.trim()}</p>
  ) : (
    <div className="rm-bub">
      <MessageBody body={body} tags={ctx.tags} me={ctx.meName} />
    </div>
  );
}

function Content({ m, ctx }: { m: Message; ctx: MessageCtx }) {
  const own = m.author_id === ctx.meId && m.kind === "user";
  const event = eventOf(m);
  if (event) return <PlanCard eventId={event} fallback={m.body} meId={ctx.meId} users={ctx.users} />;
  const poll = pollOf(m);
  if (poll) return <PollCard m={m} poll={poll} ctx={ctx} />;
  const live = liveOf(m);
  if (live) return <LiveCard messageId={m.id} live={live} own={own} user={ctx.users[m.author_id ?? ""]} name={shortName(ctx.users, m.author_id)} />;
  const voice = voiceOf(m);
  if (voice) {
    // Its sender removed the recording: the line below says so.
    if (m.removed_attachments?.some((a) => a.id === voice.att)) return <RemovedFiles removed={m.removed_attachments} />;
    return <VoiceMessage messageId={m.id} voice={voice} attachment={m.attachments.find((a) => a.id === voice.att)} own={own} meId={ctx.meId} sentAt={m.created_at} />;
  }
  const share = shareOf(m);
  const place = placeOf(m);
  const gif = gifOf(m);
  const note = noteOf(m);
  const preview = previewOf(m);
  const files = m.attachments.filter((a) => !isImage(a) && !isVideo(a));
  return (
    <>
      <Pictures attachments={m.attachments} onOpen={(id) => ctx.onPhoto(id, m)} />
      <Files attachments={files} />
      <RemovedFiles removed={m.removed_attachments} />
      {share && <ShareCard messageId={m.id} kind={share.kind as ShareKind} label={share.label} />}
      {place && <PlaceCard place={place} />}
      {gif && <LibraryGifView gif={gif} />}
      {note && (m.meta?.lost ? <div className="rm-lost"><Words body={note} ctx={ctx} /></div> : <Words body={note} ctx={ctx} />)}
      {preview && <LinkPreviewCard preview={preview} />}
    </>
  );
}

function Quote({ m, ctx }: { m: Message; ctx: MessageCtx }) {
  const r = m.reply_to!;
  const mine = r.author_id === ctx.meId;
  const who = r.kind === "promptly" || (!r.author_id && r.kind !== "system") ? "Promptly" : mine ? "You" : shortName(ctx.users, r.author_id);
  const thumb = !r.deleted ? r.what?.thumb_url : null;
  return (
    <button type="button" className="rm-quote" onClick={() => ctx.onJump(r.seq ?? -1, r.id, m.room_id)} aria-label={`Answer to ${who}: ${saidWords(r, mine)}. Go there`}>
      {thumb && <img src={thumb} alt="" loading="lazy" draggable={false} />}
      <span>
        <b>{who}</b> {saidWords(r, mine, 100)}
      </span>
    </button>
  );
}

/** This recent, somebody else's message eases in as it comes. */
const FRESH_MS = 8000;

export const Bubble = memo(function Bubble({ m, first, last, flash, ctx }: { m: Message; first: boolean; last: boolean; flash: boolean; ctx: MessageCtx }) {
  const own = m.kind === "user" && m.author_id === ctx.meId;
  const ai = m.kind === "promptly";
  const [fresh] = useState(() => !own && Math.abs(Date.now() - Date.parse(m.created_at)) < FRESH_MS);
  const who = ai ? "Promptly" : own ? "You" : shortName(ctx.users, m.author_id);
  const asker = ai && typeof m.meta?.asked_by === "string" && m.meta.asked_by !== ctx.meId ? shortName(ctx.users, m.meta.asked_by) : null;
  const forwarded = !!m.meta?.forwarded && !m.deleted;

  return (
    <div data-seq={m.seq} data-id={m.id} data-first={first || undefined} data-last={last || undefined} data-reacted={(!m.deleted && m.reactions.length > 0) || undefined} data-flash={flash || undefined} data-sticker={!!m.meta?.sticker || undefined} className={cn("rm-m", own && "rm-own", ai && "rm-ai", fresh && "rm-in")}>
      {!own && (ctx.group || ai) && <span className="rm-m-face">{last && (ai ? <Sparkles className="rm-spark" aria-hidden /> : <UserAvatar user={m.author_id ? ctx.users[m.author_id] : null} size={30} />)}</span>}
      <div className="rm-m-col">
        {first && !own && (ctx.group || ai) ? (
          <span className="rm-m-name">
            {who}
            {asker && `, for ${asker}`}
          </span>
        ) : (
          <span className="sr-only">{who}: </span>
        )}
        {m.reply_to && !m.deleted && <Quote m={m} ctx={ctx} />}
        {forwarded && <span className="rm-m-small">Forwarded</span>}
        <div className="rm-w" tabIndex={-1} data-w={m.deleted ? undefined : ""}>
          {m.deleted ? <p className="rm-bub rm-gone">Message taken back</p> : <Content m={m} ctx={ctx} />}
          {!m.deleted && (
            <>
              <Reactions m={m} ctx={ctx} />
              <button type="button" tabIndex={-1} data-lift className="rm-act" aria-label={`React to this, or do something with it: ${who}, ${timeOf(m.created_at)}`}>
                <SmilePlus aria-hidden />
              </button>
            </>
          )}
        </div>
        <span className="rm-m-time">
          <span>
            <time dateTime={m.created_at} title={fullDate(m.created_at)}>
              {timeOf(m.created_at)}
            </time>
            {m.edited_at && !m.deleted && ", changed later"}
          </span>
        </span>
        {m.pinned && !m.deleted && (
          <span className="rm-m-small">
            <Pin aria-hidden /> Kept
          </span>
        )}
        {own && !m.deleted && !!m.meta?.unanswered && <Unanswered m={m} />}
        {own && !m.deleted && outOf(m) && <Outgoing m={m} app={ctx.appName(String(m.meta?.app ?? ""))} />}
      </div>
    </div>
  );
});

/** Only the one who asked is told (the server sends it to nobody else). */
function Unanswered({ m }: { m: Message }) {
  const [busy, setBusy] = useState(false);
  const why = typeof m.meta?.unanswered === "string" ? m.meta.unanswered : "";
  return (
    <span className="rm-m-small" role="status">
      <AlertCircle aria-hidden />
      <span>{why && why.length > 3 ? why : "Promptly couldn't answer."} Only you see this.</span>
      <button
        type="button"
        data-no-press
        className="ui-reach"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          roomsApi.askAgain(m.id).catch((err) => {
            setBusy(false);
            toast.error(apiErrorMessage(err, "That couldn't be asked again just now."));
          });
        }}
      >
        Ask again
      </button>
    </span>
  );
}

function Reactions({ m, ctx }: { m: Message; ctx: MessageCtx }) {
  // Those that were here when the message first showed stay still; one added
  // while you watch pops.
  const seen = useRef<Set<string> | null>(null);
  const popped = useRef(new Set<string>());
  const hold = useRef(0);
  const held = useRef(false);
  if (!seen.current) seen.current = new Set(m.reactions.map((r) => r.emoji));
  for (const r of m.reactions)
    if (!seen.current.has(r.emoji)) {
      seen.current.add(r.emoji);
      popped.current.add(r.emoji);
    }
  if (!m.reactions.length) return null;
  const let_go = () => window.clearTimeout(hold.current);
  return (
    <div className="rm-rx" data-no-press>
      {m.reactions.map((r) => {
        const names = nameList(r.user_ids.map((id) => (id === ctx.meId ? "You" : shortName(ctx.users, id))));
        return (
          <button
            key={r.emoji}
            type="button"
            aria-pressed={r.user_ids.includes(ctx.meId)}
            aria-label={`${r.emoji} ${r.user_ids.length}: ${names}`}
            title={names}
            className="ui-reach"
            onClick={() => {
              if (held.current) held.current = false;
              else if (!ctx.readOnly && rightsIn(ctx.roomOf(m)).react) toggleReaction(m, r.emoji, ctx.meId);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              let_go();
              ctx.onReacted(m, r.emoji);
            }}
            onTouchStart={() => {
              held.current = false;
              let_go();
              hold.current = window.setTimeout(() => {
                held.current = true;
                navigator.vibrate?.(10);
                ctx.onReacted(m, r.emoji);
              }, 400);
            }}
            onTouchEnd={let_go}
            onTouchMove={let_go}
            onTouchCancel={let_go}
          >
            <i className={popped.current.has(r.emoji) ? "rm-pop" : undefined}>
              <EmojiGlyph e={r.emoji} className="h-4 w-4 object-contain" />
            </i>
            {r.user_ids.length > 1 && r.user_ids.length}
          </button>
        );
      })}
    </div>
  );
}

/** A line about the chat itself: who came, a call. */
export function Line({ m, ctx, words }: { m: Message; ctx: MessageCtx; words: string }) {
  const call = callMetaOf(m);
  if (call) return <CallLine m={m} meta={call} meId={ctx.meId} users={ctx.users} group={ctx.group} time={timeOf(m.created_at)} canCall={ctx.canCall} />;
  return (
    <div data-seq={m.seq} data-id={m.id} className="rm-line" title={fullDate(m.created_at)}>
      {words}
    </div>
  );
}

/** Yours, on screen the moment you send it, while it's on its way. */
export function PendingBubble({ p, first, last, late, ctx, onRetry, onDiscard }: { p: PendingMessage; first: boolean; last: boolean; late: boolean; ctx: MessageCtx; onRetry: () => void; onDiscard: () => void }) {
  const waiting = p.status === "failed";
  return (
    <div className="rm-m rm-own rm-out" data-first={first || undefined} data-last={last || undefined} data-pending={p.status}>
      <div className="rm-m-col">
        <div className="rm-w">
          {p.voice ? (
            <VoicePending duration_ms={p.voice.duration_ms} peaks={p.voice.peaks} />
          ) : p.poll ? (
            <div className="rm-card">
              <p className="rm-card-title">{p.poll.question}</p>
            </div>
          ) : (
            <>
              {p.files && <LocalPictures files={p.files} />}
              {p.attachments.length > 0 && <Pictures attachments={p.attachments} onOpen={() => undefined} />}
              <Files attachments={p.attachments.filter((a) => !isImage(a) && !isVideo(a))} />
              {p.place && <PlaceCard place={p.place} />}
              {p.gif && <LibraryGifView gif={p.gif} />}
              {p.body.trim() && <Words body={p.body} ctx={ctx} />}
            </>
          )}
        </div>
        {waiting ? (
          <Status>
            <AlertCircle aria-hidden />
            <span>{p.refused ? "This didn't go." : "Goes out when you're back online."}</span>
            <button type="button" className="ui-reach" onClick={onRetry}>
              <RotateCw aria-hidden /> {p.refused ? "Try again" : "Try now"}
            </button>
            <button type="button" className="ui-reach" onClick={onDiscard}>
              Remove
            </button>
          </Status>
        ) : (
          late && <Status>Sending…</Status>
        )}
      </div>
    </div>
  );
}

function Status({ children }: { children: ReactNode }) {
  return (
    <span className="rm-m-small" role="status">
      {children}
    </span>
  );
}

/** Somebody is writing, or Promptly is thinking. */
export function Dots({ user, ai, words }: { user?: RoomUser; ai?: boolean; words: string }) {
  return (
    <div className={cn("rm-m rm-in", ai && "rm-ai")} data-first data-last>
      <span className="rm-m-face">{ai ? <Sparkles className="rm-spark" aria-hidden /> : <UserAvatar user={user} size={30} />}</span>
      <div className="rm-m-col">
        <span className="sr-only">{words}</span>
        <div className="rm-bub rm-dots" aria-hidden title={words}>
          <i />
          <i />
          <i />
        </div>
      </div>
    </div>
  );
}
