/**
 * Asking everyone: the question and its answers, each a bar that fills as
 * people vote, with their faces. Tap to vote; tap again to change your mind or
 * take it back. Once everybody has voted, one button makes the winner a plan.
 */
import { useQueryClient } from "@tanstack/react-query";
import { CalendarCheck, CalendarPlus, Check, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { roomsApi, type Message, type PollDraft, type PollMeta, type PollState } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Dialog } from "@/components/shared/Dialog";
import { Field, Select, TextInput } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { MenuButton } from "@/components/shared/Menu";
import { ToggleRow } from "@/components/shared/Toggle";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { sendMessage } from "../actions";
import { userName } from "../cache";
import { useRoomsStore } from "../store";
import { dayWords, planDate } from "../when";
import type { MessageCtx } from "./ctx";
import { UserAvatar } from "./ui";

const EMPTY: PollState = { counts: {}, voters_total: 0, closed: false };

/** "until 5:00 pm", "until Saturday". */
function closesWords(iso: string, now: number): string {
  const at = new Date(iso);
  const mins = Math.round((at.getTime() - now) / 60_000);
  if (mins < 1) return "closing now";
  if (mins < 60) return `${mins} min left`;
  if (mins < 20 * 60) return `until ${at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  const day = dayWords(at, new Date(now));
  return `until ${day === "Tomorrow" || day === "Today" ? day.toLowerCase() : day}`;
}

/** Your answers, as far as this page knows them. */
export function mineOf(state: PollState, meId: string): string[] {
  if (state.mine) return state.mine;
  if (!state.voters) return [];
  return Object.entries(state.voters)
    .filter(([, ids]) => ids.includes(meId))
    .map(([o]) => o);
}

/** The answer that won, once it's plain which. */
export function winnerOf(poll: PollMeta, state: PollState): { id: string; text: string } | null {
  const top = Math.max(0, ...poll.options.map((o) => state.counts[o.id] ?? 0));
  const best = poll.options.filter((o) => top > 0 && (state.counts[o.id] ?? 0) === top);
  return best.length === 1 ? best[0] : null;
}

export function PollCard({ m, poll, ctx }: { m: Message; poll: PollMeta; ctx: MessageCtx }) {
  const { meId, users } = ctx;
  const own = m.author_id === meId;
  const state = m.poll ?? EMPTY;
  const sending = useRef(false);
  const waiting = useRef<string[] | null>(null);
  const [votesOpen, setVotesOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // A closing time: the card closes by itself when it comes.
  useEffect(() => {
    if (!poll.closes_at || poll.closed_at) return;
    const t = window.setInterval(() => setNow(Date.now()), 20_000);
    return () => window.clearInterval(t);
  }, [poll.closes_at, poll.closed_at]);

  const closed = !!poll.closed_at || state.closed || (!!poll.closes_at && now >= new Date(poll.closes_at).getTime());
  const mine = mineOf(state, meId);
  const total = state.voters_total;
  const everyone = ctx.people.length;
  const all = total >= everyone && everyone > 1;
  const best = winnerOf(poll, state);

  const vote = async (id: string) => {
    if (closed) return;
    const had = mine.includes(id);
    const next = poll.multiple ? (had ? mine.filter((x) => x !== id) : [...mine, id]) : had ? [] : [id];
    const store = useRoomsStore.getState();
    const before = state;
    // Show it at once; the server's count replaces this.
    const counts = { ...state.counts };
    for (const o of mine) if (!next.includes(o)) counts[o] = Math.max(0, (counts[o] ?? 0) - 1);
    for (const o of next) if (!mine.includes(o)) counts[o] = (counts[o] ?? 0) + 1;
    const voters_total = total + (mine.length === 0 && next.length > 0 ? 1 : 0) - (mine.length > 0 && next.length === 0 ? 1 : 0);
    const voters = state.voters
      ? Object.fromEntries(poll.options.map((o) => [o.id, [...(state.voters![o.id] ?? []).filter((u) => u !== meId), ...(next.includes(o.id) ? [meId] : [])]]))
      : undefined;
    store.patchMessage(m.room_id, m.id, (cur) => ({ ...cur, poll: { ...state, counts, voters_total, mine: next, ...(voters ? { voters } : {}) } }));
    // Changed your mind while the last vote is still on its way: this one goes after it.
    if (sending.current) {
      waiting.current = next;
      return;
    }
    sending.current = true;
    let good = before;
    try {
      for (let choice: string[] | null = next; choice; choice = waiting.current) {
        waiting.current = null;
        good = await roomsApi.votePoll(m.id, choice);
      }
      store.patchMessage(m.room_id, m.id, (cur) => ({ ...cur, poll: good }));
    } catch (err) {
      waiting.current = null;
      store.patchMessage(m.room_id, m.id, (cur) => ({ ...cur, poll: good }));
      toast.error(apiErrorMessage(err, "Your vote didn't go through. Try again."));
    } finally {
      sending.current = false;
    }
  };

  const close = async () => {
    const ok = await confirm({ title: "End the voting?", message: "Nobody can vote or change their answer after this.", confirmLabel: "End it" });
    if (!ok) return;
    try {
      useRoomsStore.getState().upsertMessage(await roomsApi.closePoll(m.id));
    } catch (err) {
      toast.error(apiErrorMessage(err, "The voting couldn't be ended. Try again."));
    }
  };

  const more = [
    ...(!poll.anonymous && total > 0 && state.voters ? [{ label: "Who voted for what", onSelect: () => setVotesOpen(true) }] : []),
    ...(!closed && (own || ctx.canModerate) ? [{ label: "End the voting", onSelect: () => void close() }] : []),
  ];
  const said = closed ? "Voting has ended" : all ? "Everyone's voted" : total === 0 ? "Nobody has voted yet" : `${total} of ${Math.max(everyone, total)} have voted`;

  return (
    <div className="rm-card" role="group" aria-label={`Poll: ${poll.question}`} data-poll={m.id}>
      <div className="flex items-start gap-1">
        <p className="rm-card-title flex-1 select-text">{poll.question}</p>
        {more.length > 0 && (
          <span className="-mr-2 -mt-2" data-no-press>
            <MenuButton label="More for this poll" items={more} />
          </span>
        )}
      </div>
      {(poll.multiple || poll.anonymous) && !closed && <p className="ui-small -mt-1 mb-1.5">{[poll.multiple && "Pick any that fit", poll.anonymous && "Nobody sees who voted"].filter(Boolean).join(". ")}</p>}
      <ul className="flex flex-col gap-1.5">
        {poll.options.map((o) => {
          const n = state.counts[o.id] ?? 0;
          const picked = mine.includes(o.id);
          const who = state.voters?.[o.id] ?? [];
          return (
            <li key={o.id}>
              <button
                type="button"
                className="rm-vote"
                onClick={() => void vote(o.id)}
                disabled={closed}
                aria-pressed={picked}
                data-best={((closed || all) && best?.id === o.id) || undefined}
                aria-label={`${o.text}: ${n} vote${n === 1 ? "" : "s"}${picked ? ", your answer" : ""}`}
              >
                <i aria-hidden style={{ width: `${total > 0 ? Math.round((n / total) * 100) : 0}%` }} />
                <span className="min-w-0 flex-1">
                  {picked && <Check className="mr-1.5 inline h-4 w-4 align-[-3px]" aria-hidden strokeWidth={2.6} />}
                  {o.text}
                </span>
                {who.length > 0 && (
                  <span className="rm-faces" aria-hidden>
                    {who.slice(0, 4).map((id) => (
                      <UserAvatar key={id} user={users[id]} size={22} />
                    ))}
                  </span>
                )}
                {(poll.anonymous || who.length > 4 || (!state.voters && n > 0)) && <b className="text-[13px] font-semibold tabular-nums">{n}</b>}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="rm-card-foot">
        {poll.planned ? (
          <span className="inline-flex items-center gap-1.5">
            <CalendarCheck className="h-4 w-4 shrink-0" aria-hidden /> Planned for {planned(poll.planned)}
          </span>
        ) : (
          <>
            <span className="flex-1">
              {said}
              {!closed && !all && poll.closes_at && `, ${closesWords(poll.closes_at, now)}`}
            </span>
            {(all || closed) && best && ctx.onPlan && (
              <Button size="sm" variant="primary" leftIcon={<CalendarPlus className="h-4 w-4" />} onClick={() => ctx.onPlan?.({ words: `${best.text} ${poll.question}`, title: best.text, pollId: m.id })}>
                Plan it
              </Button>
            )}
          </>
        )}
      </div>

      <Dialog open={votesOpen} onClose={() => setVotesOpen(false)} title={poll.question} size="sm">
        <div className="flex flex-col gap-4 pb-2">
          {poll.options.map((o) => {
            const ids = state.voters?.[o.id] ?? [];
            return (
              <section key={o.id}>
                <h3 className="ui-heading">{o.text}</h3>
                {ids.length === 0 ? (
                  <p className="ui-small py-1">Nobody</p>
                ) : (
                  <ul className="mt-1">
                    {ids.map((id) => (
                      <li key={id} className="flex min-h-[40px] items-center gap-3">
                        <UserAvatar user={users[id]} size={28} />
                        <span className="min-w-0 flex-1 truncate">{id === meId ? "You" : userName(users, id)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      </Dialog>
    </div>
  );
}

function planned(p: NonNullable<PollMeta["planned"]>): string {
  const day = dayWords(planDate(p.start, p.all_day));
  return day === "Today" || day === "Tomorrow" ? day.toLowerCase() : day;
}

// ------------------------------------------------------------------ asking

const MAX_OPTIONS = 10;
const CLOSES: { label: string; hours: number }[] = [
  { label: "When I end it", hours: 0 },
  { label: "In an hour", hours: 1 },
  { label: "In 6 hours", hours: 6 },
  { label: "In a day", hours: 24 },
  { label: "In 3 days", hours: 72 },
  { label: "In a week", hours: 168 },
];

/** "Ask everyone": a question and two to ten answers. */
export function AskSheet({ open, onClose, roomId }: { open: boolean; onClose: () => void; roomId: string }) {
  const qc = useQueryClient();
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState(["", ""]);
  const [multiple, setMultiple] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [hours, setHours] = useState(0);
  const [tried, setTried] = useState(false);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    if (!open) return;
    setQuestion("");
    setOptions(["", ""]);
    setMultiple(false);
    setAnonymous(false);
    setHours(0);
    setTried(false);
  }, [open]);

  const filled = options.map((o) => o.trim()).filter(Boolean);
  const twice = new Set(filled.map((o) => o.toLowerCase())).size < filled.length;
  const wrong = tried && (filled.length < 2 ? "Give at least two answers." : twice ? "Two answers are the same." : null);
  const set = (i: number, v: string) => setOptions((cur) => cur.map((x, j) => (j === i ? v : x)));
  const add = () => {
    if (options.length >= MAX_OPTIONS) return;
    setOptions((cur) => [...cur, ""]);
    requestAnimationFrame(() => inputs.current[options.length]?.focus());
  };

  const send = () => {
    setTried(true);
    if (!question.trim() || filled.length < 2 || twice) return;
    const poll: PollDraft = { question: question.trim(), options: filled, multiple, anonymous, closes_at: hours ? new Date(Date.now() + hours * 3600_000).toISOString() : null };
    void sendMessage(qc, roomId, { body: "", reply_to_id: null, attachments: [], poll });
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Ask everyone"
      size="md"
      footer={
        <Button variant="primary" block onClick={send}>
          Send the poll
        </Button>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <Field label="Question" error={tried && !question.trim() ? "Ask something." : undefined}>
          <TextInput data-autofocus value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={300} placeholder="Where shall we go for lunch?" />
        </Field>
        <fieldset>
          <legend className="ui-heading mb-1.5">Answers</legend>
          <div className="flex flex-col gap-2">
            {options.map((o, i) => (
              <div key={i} className="flex items-center gap-1">
                <TextInput
                  ref={(el) => {
                    inputs.current[i] = el;
                  }}
                  value={o}
                  onChange={(e) => set(i, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    if (i < options.length - 1) inputs.current[i + 1]?.focus();
                    else if (o.trim()) add();
                  }}
                  maxLength={120}
                  placeholder={`Answer ${i + 1}`}
                  aria-label={`Answer ${i + 1}`}
                  className="flex-1"
                />
                {options.length > 2 && <IconButton label={`Remove answer ${i + 1}`} icon={X} onClick={() => setOptions((cur) => cur.filter((_, j) => j !== i))} />}
              </div>
            ))}
          </div>
          {wrong && (
            <p role="alert" className="mt-1.5 text-sm text-[var(--danger)]">
              {wrong}
            </p>
          )}
          {options.length < MAX_OPTIONS && (
            <Button variant="ghost" size="sm" leftIcon={<Plus className="h-4 w-4" />} onClick={add} className="mt-1.5">
              Another answer
            </Button>
          )}
        </fieldset>
        <div>
          <ToggleRow title="More than one answer each" checked={multiple} onChange={setMultiple} />
          <ToggleRow title="Hide who voted" detail="Everybody sees the counts, nobody the names" checked={anonymous} onChange={setAnonymous} />
          <label className="flex min-h-[52px] items-center justify-between gap-3">
            <span>Voting ends</span>
            <Select value={String(hours)} onChange={(e) => setHours(Number(e.target.value))} className="w-auto">
              {CLOSES.map((c) => (
                <option key={c.hours} value={String(c.hours)}>
                  {c.label}
                </option>
              ))}
            </Select>
          </label>
        </div>
      </form>
    </Dialog>
  );
}

