import { useQuery } from "@tanstack/react-query";
import { CalendarDays, CheckCircle2, ChevronDown, FileText, Hash, Mail, NotebookPen, Phone, Plane, StickyNote, Video, X, type LucideIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { apiClient } from "@/api/client";
import type { ThingRef } from "@/api/connections";
import { personPath, type PersonPage, type PersonRef } from "@/api/peopleHub";
import type { GroupKey, NextItem, TogetherItem } from "@/api/together";
import { timeLabel } from "@/calendar/dates";
import { todayISO } from "@/items/ui";
import { toast } from "@/store/toastStore";
import { TogetherGroups } from "@/together/Together";
import { useTogether } from "@/together/useTogether";
import { cn } from "@/utils/cn";

import { AppSection } from "./AppSection";
import type { Book, Plan } from "./book";
import { fmtDate, shortName } from "./model";
import { photosPersonPath } from "./photosLink";
import { INTERACTION_META } from "./shared";
import { howLong, onDay } from "./soon";
import type { Contact, InteractionType, PagePart } from "./types";
import { daysBetween } from "@/items/ui";

/* "You and Mum": photos together, what's planned, the last calls and emails,
 * and what you share. From your own apps, gathered for you alone. */

export type Moment =
  | { kind: "call"; id: string; at: string; day: string; video: boolean; group: boolean; mine: boolean; answered: boolean; seconds: number }
  | { kind: "email"; id: string; at: string; day: string; title: string; from_them: boolean; url: string }
  | Plan
  | { kind: "logged"; id: string; at: string; day: string; type: InteractionType; title: string };

export interface Moments {
  last: { day: string; how: string } | null;
  coming: Plan[];
  moments: Moment[];
}

export function useMoments(ref: PersonRef | null, stamp: string) {
  return useQuery({
    queryKey: ["people-hub", "moments", ref, stamp],
    queryFn: async () => (await apiClient.get<Moments>(`${personPath(ref as PersonRef)}/moments`)).data,
    enabled: !!ref,
    staleTime: 30_000,
    retry: 1,
    placeholderData: (was, q) => (q && JSON.stringify(q.queryKey[2]) === JSON.stringify(ref) ? was : undefined),
  });
}

const cap = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);

/** "Saturday, 12:30", "14 January, 9:20", "Friday". */
export function planWhen(p: Plan, today: string): string {
  const d = cap(onDay(p.day, today).replace(/^on /, ""));
  const last = p.last_day > p.day ? ` to ${fmtDate(p.last_day, { year: false })}` : "";
  return `${d}${last}${p.all_day ? "" : `, ${timeLabel(new Date(p.at))}`}`;
}

/** "Yesterday", "9 days ago", "18 December". */
export function wasWhen(day: string, today: string): string {
  const n = daysBetween(day, today);
  if (n <= 0) return "Today";
  if (n === 1) return "Yesterday";
  return n < 180 ? `${howLong(n)} ago` : fmtDate(day);
}

function minutes(s: number): string {
  if (s < 60) return "less than a minute";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"}`;
  return `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim();
}

export function momentLine(m: Moment, name: string, today: string): { icon: LucideIcon; title: string; small: string; url: string | null } {
  const when = wasWhen(m.day, today);
  if (m.kind === "call") {
    const what = m.group ? "A call together" : m.mine ? "You called" : `${name} called`;
    const title = m.answered ? (m.video && !m.group ? "Video call" : what) : m.mine ? "You called, no answer" : `You missed ${name}`;
    return { icon: m.video ? Video : Phone, title, small: m.answered ? `${when}, ${minutes(m.seconds)}` : when, url: null };
  }
  if (m.kind === "email") return { icon: Mail, title: m.title || "An email", small: `${m.from_them ? `From ${name}` : "From you"}, ${when.toLowerCase()}`, url: m.url };
  if (m.kind === "plan") return { icon: CalendarDays, title: m.title, small: [when, m.place].filter(Boolean).join(", "), url: m.url };
  const meta = INTERACTION_META[m.type] ?? INTERACTION_META.other;
  return { icon: m.type === "other" ? NotebookPen : meta.icon, title: m.title || meta.verb, small: m.title ? `${meta.verb}, ${when.toLowerCase()}` : when, url: null };
}

const HERE: readonly GroupKey[] = ["calendar", "mail", "photos"];
const SHARED_ICON: Partial<Record<GroupKey, LucideIcon>> = { files: FileText, notes: StickyNote, todo: CheckCircle2, trips: Plane };
/** With a day of its own ("Give Sam the ladder back", a trip together). Plans
 *  and birthdays are on the page already. */
const NEXT_ICON: Partial<Record<NextItem["kind"], LucideIcon>> = { task: CheckCircle2, trip: Plane, booking: Plane };
const HERE_TOO: readonly GroupKey[] = ["todo", "trips", "files", "notes"];

export function YouAnd({
  book,
  c,
  guest,
  page,
  moments,
  hidden,
  nextPlan,
}: {
  book: Book | null;
  c: Contact;
  guest: boolean;
  page: PersonPage | undefined;
  moments: Moments | undefined;
  hidden: ReadonlySet<PagePart>;
  /** Shown above already. */
  nextPlan: string | null;
}) {
  const today = todayISO();
  const name = shortName(c);
  const [all, setAll] = useState(false);
  const [more, setMore] = useState(false);
  const files = !hidden.has("files");
  const about = useMemo<ThingRef | null>(() => {
    if (!files || !page) return null;
    if (page.contact) return { kind: "contact", id: `${page.contact.file_id}:${page.contact.contact_id}` };
    if (page.photo_person_id) return { kind: "person", id: page.photo_person_id };
    return page.user ? { kind: "user", id: page.user.id } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, page?.contact?.file_id, page?.contact?.contact_id, page?.photo_person_id, page?.user?.id]);
  const ownNotes = !!page?.sections?.some((s) => s.key === "notes" && s.items.length);
  const hide = useMemo(() => (ownNotes ? [...HERE, "notes" as const] : HERE), [ownNotes]);
  const t = useTogether(about, { hide });

  const photos = hidden.has("photos") ? null : page?.photos;
  const coming = hidden.has("plans") ? [] : (moments?.coming ?? []).filter((p) => p.id !== nextPlan);
  const past = (moments?.moments ?? []).filter((m) => !((m.kind === "call" && hidden.has("calls")) || (m.kind === "email" && hidden.has("emails")) || (m.kind === "plan" && hidden.has("plans"))));
  const shared: { key: GroupKey; i: TogetherItem }[] = t.groups.filter((g) => HERE_TOO.includes(g.key)).sort((a, b) => HERE_TOO.indexOf(a.key) - HERE_TOO.indexOf(b.key)).flatMap((g) => g.items.slice(0, 2).map((i) => ({ key: g.key, i })));
  const next = t.next.filter((n) => NEXT_ICON[n.kind]);
  const sections = files ? (page?.sections ?? []).filter((s) => s.items.length || s.note) : [];
  const rooms = files ? page?.rooms ?? [] : [];
  const deeper = !!about && (t.groups.length > 0 || t.might.length > 0 || sections.length > 0 || rooms.length > 0);
  const rows = all ? past : past.slice(0, 4);
  if (!photos?.count && !coming.length && !past.length && !next.length && !shared.length && !deeper) return null;

  const forget = (id: string) => {
    const key = id.replace(/^logged:/, "");
    const was = c.interactions.find((i) => i.id === key);
    if (!was || !book) return;
    book.edit(c, (x) => void (x.interactions = x.interactions.filter((i) => i.id !== key)));
    toast.success("Removed", {
      action: {
        label: "Undo",
        onClick: () =>
          book.edit(c, (x) => {
            if (!x.interactions.some((i) => i.id === key)) x.interactions = [...x.interactions, was].sort((a, b) => b.date.localeCompare(a.date));
          }),
      },
    });
  };

  return (
    <section className="ct-sec">
      <h3>
        You and {name}
        {!!photos?.count && (
          <Link to={photosPersonPath(photos.person_id)}>
            {photos.count.toLocaleString()} {photos.count === 1 ? "photo" : "photos"}
          </Link>
        )}
      </h3>
      {!!photos?.items.length && (
        <div className="ct-strip">
          {photos.items.slice(0, 4).map((p, i) => (
            <Link key={p.id} to={photosPersonPath(photos.person_id)} aria-label={`Photo ${i + 1} of ${name}`}>
              {p.thumb && <img src={p.thumb} alt="" loading="lazy" />}
            </Link>
          ))}
        </div>
      )}
      {(all ? coming : coming.slice(0, 3)).map((p) => (
        <Line key={p.id} icon={CalendarDays} title={p.title} small={[planWhen(p, today), p.place].filter(Boolean).join(", ")} url={p.url} />
      ))}
      {next.slice(0, 3).map((n) => (
        <Line
          key={`${n.kind}${n.id}`}
          icon={NEXT_ICON[n.kind] ?? CalendarDays}
          title={n.title}
          small={[n.days < 0 ? "Overdue" : cap(onDay(n.day, today).replace(/^on /, "")), n.time && timeLabel(new Date(`${n.day}T${n.time}`)), n.sub].filter(Boolean).join(", ")}
          url={n.href}
        >
          {(n.kind === "task" || n.kind === "trip") && (
            <button type="button" className="ct-x" aria-label={`${n.title.slice(0, 80)} isn't about ${name}`} title="Not this" onClick={() => void t.no({ kind: n.kind as "task" | "trip", id: n.id })}>
              <X className="h-[17px] w-[17px]" />
            </button>
          )}
        </Line>
      ))}
      {rows.map((m) => {
        const l = momentLine(m, name, today);
        return (
          <Line key={m.id} {...l}>
            {m.kind === "logged" && book?.item.canEdit && (
              <button type="button" className="ct-x" aria-label={`Remove ${l.title.slice(0, 80)}`} onClick={() => forget(m.id)}>
                <X className="h-[17px] w-[17px]" />
              </button>
            )}
          </Line>
        );
      })}
      {(past.length > 4 || coming.length > 3) && (
        <button type="button" className="ct-small min-h-[44px]" aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all ? "Show less" : "Show more"}
        </button>
      )}
      {shared.slice(0, 3).map(({ key, i }) => (
        <Line key={`${i.kind}${i.id}`} icon={SHARED_ICON[key] ?? FileText} title={i.title} small={i.why || i.subtitle} url={i.href} />
      ))}
      {deeper && (
        <button type="button" className="ct-small flex min-h-[44px] items-center gap-1.5" aria-expanded={more} onClick={() => setMore((m) => !m)}>
          Everything else with {name} <ChevronDown aria-hidden className={cn("h-4 w-4 transition", more && "rotate-180")} />
        </button>
      )}
      {more && (
        <div className="flex flex-col gap-4 pt-2">
          <TogetherGroups t={t} panel />
          {rooms.length > 0 && (
            <div>
              {rooms.map((r) => (
                <Line key={r.room_id} icon={Hash} title={r.name} small={r.space ? `A room in ${r.space}` : "A room you're both in"} url={`/rooms/r/${r.room_id}`} />
              ))}
            </div>
          )}
          {sections.map((s) => (
            <AppSection key={s.key} s={s} />
          ))}
        </div>
      )}
      <p className="ct-small mt-2">From your own calendar, calls, mail and photos. {guest ? "Only you see it here." : "Only you see this."}</p>
    </section>
  );
}

export function Line({ icon: Icon, title, small, url, children }: { icon: LucideIcon; title: string; small: string; url: string | null; children?: React.ReactNode }) {
  const inner = (
    <>
      <Icon aria-hidden className="h-5 w-5" />
      <span>
        <b>{title}</b>
        {small && <small>{small}</small>}
      </span>
    </>
  );
  return (
    <div className="ct-ln">
      {url ? (
        <Link to={url} className="ct-ln-main">
          {inner}
        </Link>
      ) : (
        <div className="ct-ln-main">{inner}</div>
      )}
      {children}
    </div>
  );
}
