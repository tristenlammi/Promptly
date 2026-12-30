import { useQuery } from "@tanstack/react-query";
import { CalendarCheck, ChevronDown, ChevronRight, Monitor, Phone } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { bookingApi, type BookingOption, type BookingQuestion, type BookingRun } from "@/api/booking";
import type { ActivityStep } from "@/components/chat/ToolActivityCard";
import { Button } from "@/components/shared/Button";
import { Field, TextInput } from "@/components/shared/Field";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { useBooking, useWatch } from "./useBooking";

import "./booking.css";

/** The bookings a reply began, where it began them. */
export function BookingCards({ steps }: { steps: ActivityStep[] }) {
  const ids = [...new Set(steps.map((s) => (s.meta as { booking?: unknown } | null | undefined)?.booking).filter((x): x is string => typeof x === "string"))];
  return (
    <>
      {ids.map((id) => (
        <BookingCard key={id} id={id} />
      ))}
    </>
  );
}

/** The ones they watch. The chat draws a reply anew once it is all there, and the
 *  card with it: what was opened meanwhile stays open. */
const watched = new Set<string>();

/**
 * One booking, from "Looking for a time" to "Booked": the same card all the
 * way, changing in place. Nothing is booked before "Book it" is pressed here,
 * and that press is for the card that is shown: it carries its number.
 */
export function BookingCard({ id }: { id: string }) {
  const { run, gone, put, follow } = useBooking(id);
  const [busy, setBusy] = useState<string | null>(null);
  const [watching, setWatching] = useState(watched.has(id));
  const watch = (on: boolean) => {
    if (on) watched.add(id);
    else watched.delete(id);
    setWatching(on);
  };
  const card = useRef<HTMLElement | null>(null);
  // A new part of the way eases in; what only changes a line doesn't.
  const part = run && `${run.state === "booking" ? "working" : run.state}-${run.question?.id ?? run.card?.version ?? ""}`;
  useEffect(() => {
    if (part && card.current) keepInSight(card.current);
  }, [part, watching]);
  if (gone) return null;
  if (!run) return <div aria-hidden className="bk bk-wait" />;

  const act: Act = async (name, what) => {
    if (busy) return false;
    setBusy(name);
    try {
      const next = await what();
      if (next) put(next);
      return true;
    } catch (e) {
      toast.error(apiErrorMessage(e, "That didn't get through. Try again."));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const props = { run, act, busy };
  return (
    <section ref={card} aria-label={`Booking, ${run.request.place || run.request.what || "an appointment"}`} className="bk" data-state={run.state}>
      <p role="status" className="sr-only">
        {spoken(run)}
      </p>
      <div key={part} className="bk-part">
        {run.state === "ready" && run.card ? (
          <Ready {...props} card={run.card} />
        ) : run.state === "booked" ? (
          <Booked run={run} />
        ) : run.question?.kind === "details" ? (
          <Details {...props} q={run.question} />
        ) : run.question?.kind === "computer" ? (
          <NoComputer {...props} q={run.question} />
        ) : run.state === "yours" && run.question ? (
          <Yours {...props} q={run.question} />
        ) : run.question ? (
          <Asks {...props} q={run.question} />
        ) : run.ended_at ? (
          <Over {...props} follow={follow} />
        ) : (
          <Working {...props} watching={watching} watch={watch} />
        )}
      </div>
    </section>
  );
}

/** The card grows downwards, under the box to write in: who is at the end of the
 *  chat stays there. Who has scrolled up to read isn't moved. */
function keepInSight(el: HTMLElement) {
  let box = el.parentElement;
  while (box && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
  if (!box) return;
  const left = box.scrollHeight - box.scrollTop - box.clientHeight;
  if (left > 1 && left < el.offsetHeight + 160) box.scrollTo({ top: box.scrollHeight });
}

type Act = (name: string, what: () => Promise<BookingRun | void>) => Promise<boolean>;
interface Part {
  run: BookingRun;
  act: Act;
  busy: string | null;
}

/** What a screen reader says when the card changes. Not every step. */
function spoken(run: BookingRun): string {
  const c = run.card;
  if (run.state === "ready" && c) return `Ready to book: ${c.place}, ${c.long_day}, ${c.time}. Nothing is booked yet.`;
  if (run.state === "booking") return "Booking it.";
  if (run.state === "booked") return c ? `Booked. ${c.place}, ${c.long_day}, ${c.time}.` : "Booked.";
  if (run.held && !run.question && !run.ended_at) return "It waits for you at your computer.";
  if (run.question) return run.question.kind === "times" ? "Choose a time." : run.question.text;
  if (run.ended_at) return `${ENDED[run.state] ?? "It didn't work out"}. ${run.result?.why ?? ""}`;
  return "Working on your booking.";
}

const Acts = ({ children }: { children: ReactNode }) => <div className="bk-acts">{children}</div>;
const wish = (r: BookingRun["request"]) => [r.what, r.place].filter(Boolean).join(", ");

// ---- while it works ---------------------------------------------------------

function Working({ run, act, busy, watching, watch }: Part & { watching: boolean; watch: (on: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const list = useId();
  const page = useId();
  const doing = run.held ? "Waiting for you" : run.doing || "Getting ready";
  const pressing = run.state === "booking";
  return (
    <>
      <div className="bk-now">
        <span aria-hidden className="bk-mark" data-still={run.held || undefined}>
          <i />
          <i />
          <i />
        </span>
        <div className="min-w-0 flex-1">
          <p key={doing} className="bk-doing">
            {doing}
          </p>
          <p className="bk-soft truncate">{run.held ? `You have the page at ${run.computer || "your computer"}. Press Done there` : pressing && run.card ? `${run.card.place}, ${run.card.day}, ${run.card.time}` : wish(run.request)}</p>
        </div>
      </div>
      {watching && <Watch id={page} run={run} act={act} busy={busy} />}
      {open && (
        <ol id={list} className="bk-steps">
          {run.steps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ol>
      )}
      <Acts>
        <button type="button" className="bk-fold" aria-expanded={watching} aria-controls={page} onClick={() => watch(!watching)}>
          Watch
          <ChevronDown aria-hidden />
        </button>
        {run.steps.length > 1 && (
          <button type="button" className="bk-fold" aria-expanded={open} aria-controls={list} onClick={() => setOpen(!open)}>
            Steps
            <ChevronDown aria-hidden />
          </button>
        )}
        {!pressing && (
          <Button variant="ghost" className="ml-auto" loading={busy === "stop"} onClick={() => void act("stop", () => bookingApi.stop(run.id))}>
            Stop
          </Button>
        )}
      </Acts>
    </>
  );
}

/** The page at their computer, live. Pictures only: what is pressed here does nothing there. */
function Watch({ id, run, act, busy }: Part & { id: string }) {
  const src = useWatch(run.id);
  const [near, setNear] = useState(false);
  const site = run.computer || "your computer";
  return (
    <div id={id} className="bk-watch">
      <div className="bk-live" data-near={near || undefined} tabIndex={near ? 0 : undefined} role={near ? "group" : undefined} aria-label={near ? "The page, larger" : undefined}>
        {src ? (
          <button type="button" aria-label={near ? "Show the whole page" : "Show it larger"} onClick={() => setNear(!near)}>
            <img src={src} alt={`The page on ${site} as it is now`} />
          </button>
        ) : (
          <p className="bk-soft">{run.held ? "You have it on your screen there." : run.computer_here ? "The page comes in a moment" : `${site} isn't there right now.`}</p>
        )}
      </div>
      <button type="button" className="bk-fold" disabled={!!busy || !run.computer_here} onClick={() => void act("show", async () => void (await bookingApi.show(run.id)))}>
        <Monitor aria-hidden />
        Open it on {site}
      </button>
    </div>
  );
}

// ---- questions --------------------------------------------------------------

/** A choice: a large row. The day comes first, then the time. */
function Choice({ onClick, disabled, busy, title, big, lines }: { onClick: () => void; disabled: boolean; busy: boolean; title: ReactNode; big?: ReactNode; lines: (string | undefined)[] }) {
  const more = lines.filter(Boolean);
  return (
    <button type="button" className="bk-choice" disabled={disabled} aria-busy={busy || undefined} onClick={onClick}>
      <span className="min-w-0 flex-1">
        <span className="bk-choice-title">
          {title}
          {big && <b>{big}</b>}
        </span>
        {more.map((l) => (
          <span key={l} className="bk-soft block">
            {l}
          </span>
        ))}
      </span>
      {busy ? <span aria-hidden className="ui-spin" /> : <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-[var(--text-subtle)]" />}
    </button>
  );
}

function Asks({ run, act, busy, q }: Part & { q: BookingQuestion }) {
  const [text, setText] = useState("");
  const say = (choice: string | null, words = "") => void act(choice ?? "text", () => bookingApi.answer(run.id, q.id, choice, words));
  const options = q.options ?? [];
  const choice = (o: BookingOption) => <Choice key={o.id} busy={busy === o.id} disabled={!!busy} onClick={() => say(o.id)} title={o.day ?? o.text} big={o.time} lines={[o.note, o.near, o.also]} />;

  if (q.kind === "times")
    return (
      <>
        <Head title="Choose a time" more={q.text || wish(run.request)} />
        <div className="bk-choices">{options.map(choice)}</div>
        <Acts>
          <Button variant="ghost" loading={busy === "none"} disabled={!!busy} onClick={() => say("none")}>
            None of these
          </Button>
        </Acts>
      </>
    );
  if (q.kind === "login")
    return (
      <>
        <Head title="Which account?" more={run.request.place} />
        <div className="bk-choices">
          {(q.logins ?? []).map((l) => (
            <Choice key={l.id} busy={busy === l.id} disabled={!!busy} onClick={() => say(l.id)} title={l.title || l.name} lines={[l.title ? l.name : undefined]} />
          ))}
        </div>
        <Acts>
          <Button variant="ghost" loading={busy === "self"} disabled={!!busy} onClick={() => say("self")}>
            I'll sign in myself
          </Button>
          <Button variant="ghost" loading={busy === "no"} disabled={!!busy} onClick={() => say("no")}>
            Not now
          </Button>
        </Acts>
      </>
    );
  if (q.kind === "press" || q.kind === "check")
    return (
      <>
        <Head title={q.text} more={q.more} />
        {run.picture !== null && <Picture run={run} />}
        <Acts>
          {options.map((o, i) => (
            <Button key={o.id} variant={i === 0 ? "primary" : "ghost"} loading={busy === o.id} disabled={!!busy} onClick={() => say(o.id)}>
              {o.text}
            </Button>
          ))}
          {q.phone && <Call phone={q.phone} />}
        </Acts>
      </>
    );
  return (
    <>
      <Head title={q.text} more={run.request.place} />
      {options.length > 0 && <div className="bk-choices">{options.map(choice)}</div>}
      <form
        className="bk-say"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) say(null, text.trim());
        }}
      >
        <TextInput aria-label={options.length ? "Something else" : q.text} placeholder={options.length ? "Something else" : "Your answer"} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" variant={options.length ? "secondary" : "primary"} loading={busy === "text"} disabled={!text.trim() || !!busy}>
          Send
        </Button>
      </form>
      <Acts>
        <Button variant="ghost" loading={busy === "stop"} disabled={!!busy} onClick={() => void act("stop", () => bookingApi.stop(run.id))}>
          Stop
        </Button>
      </Acts>
    </>
  );
}

function Head({ title, more, icon }: { title: ReactNode; more?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="bk-head">
      {icon && (
        <span aria-hidden className="bk-icon">
          {icon}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <h3 className="bk-title">{title}</h3>
        {more && <p className="bk-soft">{more}</p>}
      </div>
    </div>
  );
}

/** What only they can do, in the window at their computer. */
function Yours({ run, act, busy, q }: Part & { q: BookingQuestion }) {
  const [shown, setShown] = useState(false);
  const show = () => void act("show", async () => void (await bookingApi.show(run.id))).then((ok) => ok && setShown(true));
  return (
    <>
      <Head icon={<Monitor />} title={q.text} more={q.more} />
      {q.detail && <p className="bk-note">{q.detail}</p>}
      {!run.computer_here && <p className="bk-note">{run.computer || "Your computer"} isn't there right now. This waits for it.</p>}
      <Acts>
        <Button variant={shown ? "secondary" : "primary"} loading={busy === "show"} disabled={!!busy || !run.computer_here} onClick={show}>
          {shown ? "Show it again" : "Show at my computer"}
        </Button>
        <Button variant={shown ? "primary" : "secondary"} loading={busy === "done"} disabled={!!busy} onClick={() => void act("done", () => bookingApi.done(run.id))}>
          I've done it
        </Button>
        <Button variant="ghost" loading={busy === "no"} disabled={!!busy} onClick={() => void act("no", () => bookingApi.answer(run.id, q.id, "no"))}>
          Not now
        </Button>
      </Acts>
    </>
  );
}

function NoComputer({ run, act, busy, q }: Part & { q: BookingQuestion }) {
  return (
    <>
      <Head icon={<Monitor />} title={q.text} more={wish(run.request)} />
      <p className="bk-note">
        {q.computer
          ? `${q.computer} is on. In Promptly there, open Settings, then General, and turn on "Book appointments from this computer".`
          : 'Turn it on and open Promptly for Windows. Booking is turned on there in Settings, under General: "Book appointments from this computer".'}{" "}
        It then begins by itself.
      </p>
      <Acts>
        <Button variant="ghost" loading={busy === "stop"} onClick={() => void act("stop", () => bookingApi.stop(run.id))}>
          Stop
        </Button>
      </Acts>
    </>
  );
}

/** Asked once: what a place wants to know from everybody. */
function Details({ run, act, busy, q }: Part & { q: BookingQuestion }) {
  const [d, setD] = useState({ name: q.name ?? "", email: q.email ?? "", phone: q.phone ?? "" });
  const [wrong, setWrong] = useState("");
  const set = (k: keyof typeof d) => (e: { target: { value: string } }) => (setWrong(""), setD({ ...d, [k]: e.target.value }));
  const save = (e: FormEvent) => {
    e.preventDefault();
    void act("save", async () => {
      try {
        await bookingApi.saveDetails(d);
      } catch (x) {
        setWrong(apiErrorMessage(x, "Couldn't save that. Try again."));
      }
    });
  };
  return (
    <form onSubmit={save}>
      <Head title={q.text} more="The place gets these when you book. Asked once, and kept in your settings." />
      <div className="bk-fields">
        <Field label="Name">
          <TextInput autoComplete="name" value={d.name} maxLength={120} onChange={set("name")} />
        </Field>
        <Field label="Email">
          <TextInput type="email" autoComplete="email" value={d.email} maxLength={254} onChange={set("email")} />
        </Field>
        <Field label="Phone" error={wrong || undefined}>
          <TextInput type="tel" autoComplete="tel" value={d.phone} maxLength={40} onChange={set("phone")} />
        </Field>
      </div>
      <Acts>
        <Button type="submit" variant="primary" loading={busy === "save"} disabled={!d.name.trim() || !d.email.trim() || !d.phone.trim()}>
          Save and go on
        </Button>
        <Button variant="ghost" type="button" disabled={!!busy} onClick={() => void act("stop", () => bookingApi.stop(run.id))}>
          Stop
        </Button>
      </Acts>
    </form>
  );
}

// ---- the card with the button -----------------------------------------------

const UNSURE: Record<string, string> = { time: "time", day: "day", price: "price" };

function When({ card }: { card: NonNullable<BookingRun["card"]> }) {
  return (
    <p className="bk-when">
      <span>{card.long_day}</span>
      <span>
        {card.time}
        {card.until && <small> to {card.until}</small>}
      </span>
    </p>
  );
}

function Ready({ run, act, busy, card }: Part & { card: NonNullable<BookingRun["card"]> }) {
  const unsure = card.unsure.map((u) => UNSURE[u]).filter(Boolean);
  return (
    <>
      <p className="bk-place">{card.place}</p>
      <p className="bk-soft">
        {card.service}
        {card.with_whom && ` with ${card.with_whom}`}
      </p>
      <When card={card} />
      {card.also && <p className="bk-soft">{card.also}</p>}
      {card.near && <p className="bk-soft">{card.near}</p>}
      <dl className="bk-facts">
        <Fact name="Price">{card.price || <span className="bk-none">Not shown</span>}</Fact>
        <Fact name="Cancelling">{card.cancellation || <span className="bk-none">Not shown</span>}</Fact>
        {card.for_whom && <Fact name="For">{card.for_whom}</Fact>}
        {card.address && <Fact name="Where">{card.address}</Fact>}
        {!!card.agrees?.length && (
          <Fact name="You agree to">
            {card.agrees.map((a) => (
              <span key={a} className="bk-agree">
                {a}
              </span>
            ))}
          </Fact>
        )}
        <Fact name="Booked as">
          {card.name}
          <small>{card.email}</small>
        </Fact>
      </dl>
      {card.extra && <p className="bk-note">{card.extra}</p>}
      {unsure.length > 0 && <p className="bk-note">The page doesn't show the {unsure.join(" and the ")} here. Look at it before you book.</p>}
      {run.picture !== null && <Picture run={run} open={unsure.length > 0} />}
      <Acts>
        <Button variant="primary" size="lg" className="bk-book" loading={busy === "book"} disabled={!!busy} onClick={() => void act("book", () => bookingApi.book(run.id, card.version))}>
          Book it
        </Button>
        <Button variant="ghost" size="lg" loading={busy === "no"} disabled={!!busy} onClick={() => void act("no", () => bookingApi.answer(run.id, card.id, "no"))}>
          Not this one
        </Button>
      </Acts>
    </>
  );
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </div>
);

/** The page as the computer has it now. Looked at only when they want to. */
function Picture({ run, open: first = false }: { run: BookingRun; open?: boolean }) {
  const [open, setOpen] = useState(first);
  const at = useId();
  const { data, isError } = useQuery({ queryKey: ["booking-picture", run.id, run.picture], queryFn: () => bookingApi.picture(run.id), enabled: open, staleTime: Infinity, gcTime: 60_000, retry: 1 });
  const [src, setSrc] = useState("");
  useEffect(() => {
    if (!data) return;
    const u = URL.createObjectURL(data);
    setSrc(u);
    return () => URL.revokeObjectURL(u);
  }, [data]);
  const site = run.card?.host;
  return (
    <div className="bk-see">
      <button type="button" className="bk-fold" aria-expanded={open} aria-controls={at} onClick={() => setOpen(!open)}>
        {open ? "Hide the page" : "See the page"}
        <ChevronDown aria-hidden />
      </button>
      {open && (
        <div id={at} className="bk-picture" data-in={src ? "" : undefined}>
          {isError ? <p className="bk-soft p-3">The picture isn't there any more.</p> : src && <img src={src} alt={site ? `The page at ${site}` : "The page"} />}
        </div>
      )}
    </div>
  );
}

// ---- how it ended -----------------------------------------------------------

function Booked({ run }: { run: BookingRun }) {
  const { card, result } = run;
  // It draws itself when it happens, not each time the chat is opened.
  const fresh = useRef(!run.ended_at || Date.now() - Date.parse(run.ended_at) < 15_000).current;
  return (
    <>
      <div className="bk-done">
        <svg aria-hidden viewBox="0 0 44 44" className={cn("bk-tick", fresh && "bk-tick-draws")}>
          <circle cx="22" cy="22" r="20" />
          <path d="M13.5 22.8l5.8 5.7 11.4-12.4" />
        </svg>
        <div className="min-w-0">
          <p className="bk-place">Booked</p>
          {card && <p className="bk-soft">{card.place}</p>}
        </div>
      </div>
      {card && <When card={card} />}
      <dl className="bk-facts">
        {result?.reference && (
          <Fact name="Reference">
            <span className="select-all font-medium">{result.reference}</span>
          </Fact>
        )}
        {card?.with_whom && <Fact name="With">{card.with_whom}</Fact>}
        {card?.address && <Fact name="Where">{card.address}</Fact>}
        {card?.price && <Fact name="Price">{card.price}</Fact>}
      </dl>
      {result?.text && <p className="bk-note">{result.text}</p>}
      <Acts>
        {run.event ? (
          <Link to={run.event} className="bk-link">
            <CalendarCheck aria-hidden />
            In your calendar
          </Link>
        ) : (
          result?.no_event && <span className="bk-soft">It couldn't be put in your calendar.</span>
        )}
        {result?.phone && <Call phone={result.phone} />}
      </Acts>
    </>
  );
}

function Call({ phone }: { phone: string }) {
  return (
    <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="bk-link">
      <Phone aria-hidden />
      Call {phone}
    </a>
  );
}

const ENDED: Partial<Record<BookingRun["state"], string>> = {
  none: "Not possible online",
  stopped: "Stopped",
  failed: "It didn't work out",
  expired: "It ran out of time",
  interrupted: "It was cut short",
};

function Over({ run, act, busy, follow }: Part & { follow: () => void }) {
  const r = run.result ?? {};
  return (
    <>
      <Head title={r.pressed ? "Ask whether it's booked" : (ENDED[run.state] ?? "It didn't work out")} more={r.why} />
      {r.address && <p className="bk-note">{r.address}</p>}
      <Acts>
        {r.phone && <Call phone={r.phone} />}
        {r.url && (
          <a href={r.url} target="_blank" rel="noopener noreferrer" className="bk-link">
            Open their page
          </a>
        )}
        {!r.pressed && (
          <Button variant="ghost" loading={busy === "again"} onClick={() => void act("again", () => bookingApi.again(run.id)).then((ok) => ok && follow())}>
            Start again
          </Button>
        )}
      </Acts>
    </>
  );
}
