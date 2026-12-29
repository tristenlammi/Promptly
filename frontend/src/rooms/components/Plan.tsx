/**
 * Plans in a chat. ``PlanSheet``: what, which day, what time, where; the day
 * and time a message names are already filled in (plain rules on this device,
 * see ``planWords``). ``PlanCard``: the plan as everybody in the chat sees and
 * answers it.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import axios from "axios";
import { CalendarDays, CalendarX, Clock, MapPin } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { calendarApi, type CalEvent, type CalUser, type RsvpStatus } from "@/api/calendar";
import { roomsApi, type RoomUser } from "@/api/rooms";
import { addUsers } from "@/calendar/data";
import { addDays, combine, localZone, parseYmd, sameDay, startOfDay, timeLabel, ymd } from "@/calendar/dates";
import { describeRepeat } from "@/calendar/model";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Field, TextInput } from "@/components/shared/Field";
import { Segmented } from "@/components/shared/Segmented";
import { Skeleton } from "@/components/shared/Skeleton";
import { mapsSearchLink } from "@/maps/links";
import { useMapsReady } from "@/maps/useMapsReady";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { COMING_KEY } from "../chatActions";
import { planWords } from "../planWords";
import { useRoomsStore } from "../store";
import { dayWords, planDate, planWhen } from "../when";
import type { PlanFrom } from "./ctx";
import { PlanEventSheet } from "./PlanEventSheet";
import { UserAvatar } from "./ui";

export const eventKey = (id: string) => ["calendar", "event", id] as const;
export const roomPlansKey = (roomId: string) => ["calendar", "room-upcoming", roomId] as const;
type EventResp = { event: CalEvent; users: Record<string, CalUser> };

/** What the form starts with, for the words it came from. */
export function planStart(from: PlanFrom | null, now = new Date()): { title: string; day: string; time: string; said: string | null } {
  const read = from?.words ? planWords(from.words, now) : null;
  return { title: (from?.title || read?.title || "").slice(0, 200), day: read?.day ?? ymd(addDays(now, 1)), time: read?.time ?? "", said: read?.said ?? null };
}

export function PlanSheet({ open, onClose, room, members, meId, from }: { open: boolean; onClose: () => void; room: { id: string; name: string }; members: RoomUser[]; meId: string; from: PlanFrom | null }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [day, setDay] = useState("");
  const [time, setTime] = useState("");
  const [where, setWhere] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);

  useEffect(() => {
    if (!open) return;
    const s = planStart(from);
    setTitle(s.title);
    setDay(s.day);
    setTime(s.time);
    setWhere("");
    setTried(false);
    setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as it opens
  }, [open]);

  const days = useMemo(() => {
    const today = startOfDay(new Date());
    return Array.from({ length: 6 }, (_, i) => addDays(today, i));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fresh each time it opens
  }, [open]);
  const far = !!day && !days.some((d) => ymd(d) === day);

  const send = async () => {
    setTried(true);
    if (!title.trim() || !day || busy) return;
    setBusy(true);
    try {
      const start = time ? combine(day, time) : null;
      const got = await calendarApi.create({
        title: title.trim(),
        location: where.trim(),
        all_day: !start,
        start: start ? start.toISOString() : day,
        end: start ? new Date(start.getTime() + 3600_000).toISOString() : day,
        tz: localZone(),
        room_id: room.id,
      });
      addUsers(got.users);
      onClose();
      void qc.invalidateQueries({ queryKey: roomPlansKey(room.id) });
      void qc.invalidateQueries({ queryKey: ["calendar", "events"] });
      void qc.invalidateQueries({ queryKey: COMING_KEY });
      if (from?.pollId) await roomsApi.pollPlanned(from.pollId, got.event.event_id).then((m) => useRoomsStore.getState().upsertMessage(m), () => undefined);
    } catch (err) {
      toast.error(apiErrorMessage(err, "The plan wasn't sent. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog
        open={open && !more}
        onClose={onClose}
        title="Plan something"
        size="md"
        footer={
          <Button variant="primary" block loading={busy} onClick={() => void send()}>
            Send the plan
          </Button>
        }
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <Field label="What?" error={tried && !title.trim() ? "Give it a name." : undefined}>
            <TextInput data-autofocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Lunch at the beach" />
          </Field>
          <fieldset>
            <legend className="ui-heading mb-1.5">Which day?</legend>
            <div className="rm-days">
              {days.map((d, i) => (
                <button key={ymd(d)} type="button" aria-pressed={day === ymd(d)} aria-label={dayWords(d)} onClick={() => setDay(ymd(d))}>
                  {i === 0 ? "Today" : d.toLocaleDateString(undefined, { weekday: "short" })}
                  <b>{d.getDate()}</b>
                </button>
              ))}
            </div>
            <label className="rm-day-far" data-on={far || undefined}>
              <CalendarDays aria-hidden />
              <span className="flex-1">{far ? dayWords(parseYmd(day)) : "Another day"}</span>
              <input type="date" aria-label="Another day" value={day} min={ymd(new Date())} onChange={(e) => e.target.value && setDay(e.target.value)} />
            </label>
          </fieldset>
          <div className="grid grid-cols-2 gap-3">
            <Field label="What time?" hint={time ? undefined : "Empty is all day"}>
              <TextInput type="time" value={time} onChange={(e) => setTime(e.target.value)} />
            </Field>
            <Field label="Where?">
              <TextInput value={where} onChange={(e) => setWhere(e.target.value)} maxLength={300} placeholder="If you like" />
            </Field>
          </div>
          <div className="flex items-center justify-between gap-3">
            <p className="ui-small">Everybody here gets it in their Calendar and can answer.</p>
            <Button variant="ghost" size="sm" onClick={() => setMore(true)}>
              More choices
            </Button>
          </div>
        </form>
      </Dialog>
      <PlanEventSheet
        open={open && more}
        onClose={() => {
          setMore(false);
          onClose();
        }}
        onSaved={(id) => {
          if (from?.pollId) void roomsApi.pollPlanned(from.pollId, id).then((m) => useRoomsStore.getState().upsertMessage(m), () => undefined);
        }}
        room={room}
        members={members}
        meId={meId}
        start={{ title: title.trim(), day, time, where: where.trim() }}
      />
    </>
  );
}

function statusOf(err: unknown): number | null {
  return axios.isAxiosError(err) ? (err.response?.status ?? null) : null;
}

export function DateBlock({ date }: { date: Date }) {
  return (
    <span className="rm-date" aria-hidden>
      {date.toLocaleDateString(undefined, { weekday: "short" })}
      <b>{date.getDate()}</b>
      {date.toLocaleDateString(undefined, { month: "short" })}
    </span>
  );
}

/** "Saturday, 9:00 am to 11:00 am", "Saturday, all day", "Friday to Sunday". */
function when(ev: CalEvent): string {
  if (ev.all_day) {
    const last = parseYmd(ev.end);
    const first = parseYmd(ev.start);
    return sameDay(first, last) ? `${dayWords(first)}, all day` : `${dayWords(first)} to ${dayWords(last)}`;
  }
  const s = new Date(ev.start);
  const e = new Date(ev.end);
  return sameDay(s, e) ? `${planWhen(ev.start, false)} to ${timeLabel(e)}` : `${planWhen(ev.start, false)} to ${planWhen(ev.end, false)}`;
}

/** A plan in the chat: when, where, who's coming, and your answer. */
export function PlanCard({ eventId, fallback, meId, users }: { eventId: string; fallback: string; meId: string; users: Record<string, RoomUser> }) {
  const qc = useQueryClient();
  const mapsReady = useMapsReady();
  const q = useQuery<EventResp>({
    queryKey: eventKey(eventId),
    queryFn: () => calendarApi.event(eventId),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: (n, err) => ![403, 404].includes(statusOf(err) ?? 0) && n < 2,
  });
  const answer = useMutation({
    mutationFn: (s: Exclude<RsvpStatus, "invited">) => calendarApi.rsvp(eventId, s),
    // Shown at once; put back if it didn't get there.
    onMutate: (s) => {
      const was = qc.getQueryData<EventResp>(eventKey(eventId));
      if (was) {
        const mine = was.event.attendees.some((a) => a.user_id === meId);
        const attendees = mine ? was.event.attendees.map((a) => (a.user_id === meId ? { ...a, status: s } : a)) : was.event.attendees;
        qc.setQueryData<EventResp>(eventKey(eventId), { ...was, event: { ...was.event, my_status: s, attendees } });
      }
      return was;
    },
    onSuccess: (r) => {
      qc.setQueryData(eventKey(eventId), r);
      addUsers(r.users);
      for (const queryKey of [["calendar", "events"], ["calendar", "invites"], ["calendar", "room-upcoming"], COMING_KEY]) void qc.invalidateQueries({ queryKey });
    },
    onError: (err, _s, was) => {
      if (was) qc.setQueryData(eventKey(eventId), was);
      toast.error(apiErrorMessage(err, "Your answer didn't get there. Try again."));
    },
  });

  if (q.isLoading)
    return (
      <div className="rm-card" aria-busy="true" aria-label="Loading the plan">
        <div className="flex gap-3">
          <Skeleton className="h-[54px] w-[50px]" />
          <span className="flex flex-1 flex-col gap-2 pt-1.5">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
          </span>
        </div>
        <Skeleton className="mt-3 h-11 w-full" />
        <span className="mt-2.5 block h-5" />
      </div>
    );
  if (!q.data) {
    const st = statusOf(q.error);
    const gone = st === 404 || st === 403;
    return (
      <div className="rm-card flex items-center gap-3">
        <CalendarX className="h-5 w-5 shrink-0 text-[var(--text-muted)]" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{st === 404 ? "This plan was called off" : gone ? "You can't see this plan" : "The plan couldn't be loaded"}</span>
          {st !== 403 && <span className="ui-small block truncate">{fallback.replace(/^\p{Extended_Pictographic}\uFE0F?\s*/u, "")}</span>}
        </span>
        {!gone && (
          <Button size="sm" onClick={() => void q.refetch()}>
            Try again
          </Button>
        )}
      </div>
    );
  }
  const { event: ev, users: theirs } = q.data;
  const person = (id: string) => users[id] ?? (theirs[id] as RoomUser | undefined);
  const start = planDate(ev.start, ev.all_day);
  const past = (ev.all_day ? addDays(parseYmd(ev.end), 1) : new Date(ev.end)).getTime() < Date.now();
  const by = ev.created_by;
  const mine = by === meId;
  // Whoever planned it is coming, unless they've said otherwise.
  const going = [...(by && !ev.attendees.some((a) => a.user_id === by) ? [by] : []), ...ev.attendees.filter((a) => a.status === "going").map((a) => a.user_id)];
  const maybe = ev.attendees.filter((a) => a.status === "maybe").length;
  const inMine = mine || ev.my_status === "going" || ev.my_status === "maybe" || ev.on_my_calendar;

  return (
    <div className="rm-card" role="group" aria-label={`Plan: ${ev.title}`} data-event={ev.event_id}>
      <Link to={`/calendar/?event=${encodeURIComponent(ev.event_id)}`} className="rm-plan-head" aria-label={`${ev.title}: open in Calendar`}>
        <DateBlock date={start} />
        <span className="min-w-0 flex-1">
          <span className="rm-card-title line-clamp-2 block break-words">{ev.title}</span>
          <span className="ui-small flex items-start gap-1.5">
            <Clock className="mt-[3px] h-3.5 w-3.5 shrink-0" aria-hidden />
            {when(ev)}
          </span>
          {ev.repeat && <span className="ui-small block truncate">{describeRepeat(ev.repeat, start)}</span>}
        </span>
      </Link>
      {ev.location && (
        <p className="ui-small mt-2 flex items-start gap-1.5">
          <MapPin className="mt-[3px] h-3.5 w-3.5 shrink-0" aria-hidden />
          {mapsReady ? (
            <a href={mapsSearchLink(ev.location)} className="min-w-0 break-words underline decoration-[var(--border-strong)] underline-offset-2 hover:text-[var(--text)]">
              {ev.location}
            </a>
          ) : (
            <span className="min-w-0 break-words">{ev.location}</span>
          )}
        </p>
      )}
      {!mine && !past && (
        <Segmented<"going" | "maybe" | "declined" | "none">
          className="mt-3 w-full"
          size="lg"
          label="Are you coming?"
          value={ev.my_status && ev.my_status !== "invited" ? ev.my_status : "none"}
          onChange={(s) => s !== "none" && answer.mutate(s)}
          options={[
            { value: "going", label: "Going" },
            { value: "maybe", label: "Maybe" },
            { value: "declined", label: "Can't" },
          ]}
        />
      )}
      <div className="rm-card-foot">
        <span className="flex-1" role="status">
          {past ? "This has been" : going.length ? `${going.length} going${maybe ? `, ${maybe} maybe` : ""}${inMine ? ", in your Calendar" : ""}` : maybe ? `${maybe} maybe` : "Nobody has answered yet"}
        </span>
        {going.length > 0 && (
          <span className="rm-faces" aria-hidden>
            {going.slice(0, 5).map((id) => (
              <UserAvatar key={id} user={person(id)} size={22} />
            ))}
          </span>
        )}
      </div>
    </div>
  );
}
