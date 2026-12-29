import { Cake, CalendarDays, Check, ChevronRight, CheckSquare, FileText, Folder, Images, Link2, Mail, MapPin, Plane, Plus, Receipt, StickyNote, X, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import type { GroupKey, MightItem, NextItem, TogetherGroup, TogetherItem } from "@/api/together";
import { KIND_ICONS, ThingSearch } from "@/components/links/LinkedSection";
import { Modal } from "@/components/shared/Modal";
import { useWidth } from "@/items/ui";
import { cn } from "@/utils/cn";

import { inDays, LATE, sameThing, whoSees } from "./merge";
import type { TogetherState } from "./useTogether";
import "./together.css";

/*
 * Everything about it: the same view on a trip's first tab, in an event's
 * details and on a person's page. "Next" on top, then a few calm groups with
 * a handful each; what might belong comes last, with Add and Not this.
 *
 * The searched apps (emails, files, notes, photos) arrive after the rest and
 * always go *under* what's already there, so nothing being read moves.
 */

const HANDFUL = 3;

const GROUP_ICONS: Record<GroupKey, LucideIcon> = {
  calendar: CalendarDays, trips: Plane, todo: CheckSquare, money: Receipt, places: MapPin, linked: Link2, mail: Mail, files: FileText, notes: StickyNote, photos: Images,
};

const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`);
/** The year only when the day alone could be misread. */
const shortDay = (iso: string) => day(iso).toLocaleDateString([], { day: "numeric", month: "short", ...(Math.abs(day(iso).getTime() - Date.now()) > 300 * 86_400_000 ? { year: "numeric" } : {}) });

/** What stands at the right of a row: its day, or what it cost. */
function aside(key: GroupKey, i: TogetherItem): string {
  if (key === "money") return i.subtitle;
  if (!i.when || key === "files" || key === "notes" || key === "places") return "";
  return shortDay(i.when.length > 10 ? localDay(i.when) : i.when);
}

function localDay(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function under(key: GroupKey, i: TogetherItem): string {
  return key === "mail" && i.subtitle && !i.why.startsWith("From ") && !i.why.startsWith("To ") ? `${i.subtitle} · ${i.why}` : i.why;
}

/** "09:40" the way this person reads a clock. */
const clock = (hhmm: string) => new Date(`2000-01-01T${hhmm}:00`).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** "Not this": quiet on a phone, only under the pointer on a computer. */
function NotThis({ title, onNo, over = false }: { title: string; onNo: () => void; over?: boolean }) {
  return (
    <button
      type="button"
      onClick={onNo}
      aria-label={`Not this: ${title}`}
      title="Not this"
      className={cn(
        "flex h-10 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] opacity-50 transition hover:text-[var(--text)] hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] [@media(hover:hover)]:absolute [@media(hover:hover)]:right-0 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/row:opacity-100",
        over && "-mr-1",
      )}
    >
      <X className="h-3.5 w-3.5" />
    </button>
  );
}
/** What stands at the right gives its place to "Not this" under the pointer. */
const ASIDE = "shrink-0 tabular-nums text-[var(--text-muted)] transition-opacity [@media(hover:hover)]:group-hover/row:opacity-0 [@media(hover:hover)]:group-focus-within/row:opacity-0";

/* ================================================================ next */

/** Found in another app, so it can be wrong; the trip's own things can't. */
const FOUND: ReadonlySet<NextItem["kind"]> = new Set<NextItem["kind"]>(["event", "task", "trip"]);

const NEXT_ICONS: Record<NextItem["kind"], LucideIcon> = { booking: Plane, plan: MapPin, event: CalendarDays, task: CheckSquare, trip: Plane, birthday: Cake };

/** What's next: one thing with its day, and the few after it. ``onOpen``
 *  returns true when it dealt with the tap itself. */
export function TogetherNext({ t, onOpen, onReady }: { t: TogetherState; onOpen?: (n: NextItem) => boolean; onReady?: (key: "bookings" | "packing" | "documents") => void }) {
  const [top, ...then] = t.next;
  if (!top && !(t.ready.length && onReady)) return null;
  const open = (n: NextItem) => (e: React.MouseEvent) => {
    if (onOpen?.(n)) e.preventDefault();
  };
  return (
    <section aria-label="Next" className="tg-in rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[var(--shadow-sm)]" data-testid="together-next">
      {top && (
        <div className="group/row relative flex items-center">
        <Link to={top.href} onClick={open(top)} className="flex min-w-0 flex-1 items-center gap-4 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
          <span aria-hidden className="flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-2xl bg-[var(--surface-2)] leading-none">
            <span className="text-[11px] font-medium text-[var(--accent-text,var(--accent))]">{day(top.day).toLocaleDateString([], { month: "short" })}</span>
            <span className="mt-1 text-xl font-semibold tabular-nums text-[var(--text)]">{day(top.day).getDate()}</span>
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-medium text-[var(--text-muted)]">Next · {inDays(top.days)}</span>
            <span className="mt-0.5 block text-base font-semibold leading-snug text-[var(--text)] [overflow-wrap:anywhere]">{top.title}</span>
            {(top.time || top.sub) && <span className="mt-0.5 block truncate text-sm tabular-nums text-[var(--text-muted)]">{[top.time && clock(top.time), top.sub].filter(Boolean).join(" · ")}</span>}
          </span>
          {!FOUND.has(top.kind) && <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden />}
        </Link>
        {FOUND.has(top.kind) && <NotThis over title={top.title} onNo={() => void t.no({ kind: top.kind as "event" | "task" | "trip", id: top.id })} />}
        </div>
      )}
      {then.length > 0 && (
        <ul className="mt-3 border-t border-[var(--border)] pt-2">
          {then.map((n) => {
            const Icon = NEXT_ICONS[n.kind];
            return (
              <li key={`${n.kind}:${n.id}:${n.at}`} className="group/row relative flex items-center">
                <Link to={n.href} onClick={open(n)} className="-ml-1 flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg px-1 text-sm hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] sm:min-h-9">
                  <Icon className="h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-[var(--text)]">{n.title}</span>
                  <span className={FOUND.has(n.kind) ? ASIDE : "shrink-0 tabular-nums text-[var(--text-muted)]"}>{n.days < 0 ? "Overdue" : [shortDay(n.day), n.time && clock(n.time)].filter(Boolean).join(", ")}</span>
                </Link>
                {FOUND.has(n.kind) && <NotThis over title={n.title} onNo={() => void t.no({ kind: n.kind as "event" | "task" | "trip", id: n.id })} />}
              </li>
            );
          })}
        </ul>
      )}
      {onReady && t.ready.length > 0 && (
        <div className={cn("flex flex-wrap gap-1.5", top && "mt-3 border-t border-[var(--border)] pt-3")}>
          {t.ready.map((r) => (
            <button key={r.key} type="button" onClick={() => onReady(r.key)} className="inline-flex min-h-9 items-center rounded-full bg-[var(--surface-2)] px-3 text-xs font-medium text-[var(--text)] transition hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
              {r.text}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/* ================================================================ rows */

function Lead({ item, group }: { item: TogetherItem; group: GroupKey }) {
  const Icon = item.kind === "folder" ? Folder : group === "linked" ? (KIND_ICONS[item.kind] ?? Link2) : GROUP_ICONS[group];
  if (item.thumb) return <img src={item.thumb} alt="" loading="lazy" className="h-9 w-9 shrink-0 rounded-lg object-cover" />;
  return (
    <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-2)] text-[var(--text-muted)]">
      {item.emoji ? <span className="text-base leading-none">{item.emoji}</span> : <Icon className="h-4 w-4" />}
    </span>
  );
}

function Row({ item, group, onNo }: { item: TogetherItem; group: GroupKey; onNo: () => void }) {
  const right = aside(group, item);
  const body = (
    <>
      <Lead item={item} group={group} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-[var(--text)]">{item.title}</span>
        <span className="block truncate text-xs text-[var(--text-muted)]">{under(group, item)}</span>
      </span>
      {right && <span className={cn(ASIDE, "text-xs")}>{right}</span>}
    </>
  );
  const cls = "flex min-h-[52px] min-w-0 flex-1 items-center gap-3 rounded-xl px-1 py-1.5";
  return (
    <li className="group/row relative flex items-center">
      {item.href ? (
        <Link to={item.href} title={item.title} className={cn(cls, "transition-colors hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]")}>
          {body}
        </Link>
      ) : (
        <span className={cls}>{body}</span>
      )}
      <NotThis title={item.title} onNo={onNo} />
    </li>
  );
}

function Heading({ title, count, note, children }: { title: string; count?: number; note?: string; children?: ReactNode }) {
  return (
    <div className="mb-0.5 flex min-h-8 items-center gap-2 px-1">
      <h3 className="min-w-0 truncate text-sm font-semibold text-[var(--text)]">
        {title}
        {count ? <span className="ml-1.5 font-normal tabular-nums text-[var(--text-muted)]">{count}</span> : null}
      </h3>
      {note && <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-muted)]">{note}</span>}
      <span className="ml-auto shrink-0">{children}</span>
    </div>
  );
}

const QUIET = "inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-[var(--text-muted)] transition hover:bg-[var(--hover)] hover:text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]";

/** Photos are looked at, not read: pictures, and a line for anything else. */
function PhotoGroup({ g, onNo }: { g: TogetherGroup; onNo: (i: TogetherItem) => void }) {
  const pictures = g.items.filter((i) => i.kind === "photo" && i.thumb);
  const others = g.items.filter((i) => !pictures.includes(i));
  return (
    <section aria-label={g.title} className="tg-in" data-testid="together-photos">
      <Heading title={g.title} count={g.count} note={pictures[0]?.why} />
      {pictures.length > 0 && (
        <ul className="flex gap-1.5 overflow-x-auto px-1 pb-1">
          {pictures.map((p) => (
            <li key={p.id} className="shrink-0">
              <Link to={p.href ?? "#"} aria-label={p.title} className="block h-24 w-24 overflow-hidden rounded-xl bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                <img src={p.thumb ?? ""} alt="" loading="lazy" className="h-full w-full object-cover" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {others.length > 0 && (
        <ul className="flex flex-col">
          {others.map((i) => (
            <Row key={`${i.kind}:${i.id}`} item={i} group="photos" onNo={() => onNo(i)} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Group({ g, onNo }: { g: TogetherGroup; onNo: (i: TogetherItem) => void }) {
  const [all, setAll] = useState(false);
  // "See all" for one more row would be silly: show it.
  const few = g.items.length <= HANDFUL + 1;
  const items = all || few ? g.items : g.items.slice(0, HANDFUL);
  return (
    <section aria-label={g.title} className="tg-in" data-testid={`together-${g.key}`}>
      <Heading title={g.title} count={few ? undefined : g.count} note={g.note}>
        {!few && (
          <button type="button" onClick={() => setAll(!all)} aria-expanded={all} className={cn(QUIET, "-mr-1")}>
            {all ? "Show less" : "See all"}
          </button>
        )}
      </Heading>
      <ul className="flex flex-col">
        {items.map((i) => (
          <Row key={`${i.kind}:${i.id}`} item={i} group={g.key} onNo={() => onNo(i)} />
        ))}
      </ul>
      {all && g.count > g.items.length && <p className="px-1 py-2 text-xs text-[var(--text-muted)]">And {g.count - g.items.length} more</p>}
    </section>
  );
}

function Might({ items, sharedWith, onAdd, onNo }: { items: MightItem[]; sharedWith: string[]; onAdd: (m: MightItem) => Promise<void>; onNo: (m: MightItem) => void }) {
  const [busy, setBusy] = useState<MightItem | null>(null);
  return (
    <section aria-label="Might belong" className="tg-in" data-testid="together-might">
      <Heading title="Might belong" />
      <div className="rounded-2xl bg-[var(--surface-2)] p-1.5">
        <ul className="flex flex-col">
          {items.map((m) => {
            const sees = whoSees(m.seen_by, sharedWith);
            return (
              <li key={`${m.kind}:${m.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl px-2 py-2">
                <Lead item={m} group={m.group} />
                <span className="min-w-0 flex-1 basis-40">
                  {m.href ? (
                    <Link to={m.href} className="block truncate text-sm font-medium text-[var(--text)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                      {m.title}
                    </Link>
                  ) : (
                    <span className="block truncate text-sm font-medium text-[var(--text)]">{m.title}</span>
                  )}
                  <span className="block truncate text-xs text-[var(--text-muted)]">{under(m.group, m)}</span>
                  {sees && <span className="block text-xs text-[var(--text-muted)]">{sees}</span>}
                </span>
                <span className="ml-auto flex shrink-0 items-center gap-1">
                  <button type="button" onClick={() => onNo(m)} className={cn(QUIET, "h-9")}>
                    Not this
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null && sameThing(busy, m)}
                    onClick={() => {
                      setBusy(m);
                      void onAdd(m).finally(() => setBusy(null));
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text)] transition hover:border-[var(--highlight)] hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden /> Add
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

/* ============================================================== groups */

/**
 * The gathered groups. ``panel``: inside an event's details (no cards, one
 * column). ``extra``: a group the page draws itself, after the others (a
 * trip's album). ``empty``: said when nothing was found.
 */
export function TogetherGroups({ t, panel = false, extra, empty, title = "Everything about it" }: { t: TogetherState; panel?: boolean; extra?: ReactNode; empty?: string; title?: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [picking, setPicking] = useState(false);
  const soon = t.groups.filter((g) => !LATE.has(g.key));
  const late = t.groups.filter((g) => LATE.has(g.key));
  const draw = (g: TogetherGroup) => (g.key === "photos" ? <PhotoGroup key={g.key} g={g} onNo={(i) => void t.no(i)} /> : <Group key={g.key} g={g} onNo={(i) => void t.no(i)} />);
  const might = !t.more && t.might.length > 0 && <Might key="might" items={t.might} sharedWith={t.sharedWith} onAdd={t.add} onNo={(m) => void t.no(m)} />;
  // Two columns only once both have something, so a column never jumps across.
  const two = !panel && width >= 640 && soon.length > 0 && (t.more || late.length > 0 || !!might);
  const waiting = (t.loading || t.more) && <Waiting key="waiting" rows={t.loading ? 3 : 2} />;
  const failed = t.failed.length > 0 && !t.more && (
    <p key="failed" className="px-1 text-xs text-[var(--text-muted)]">
      Couldn't look in {t.failed.join(" and ")} just now.{" "}
      <button type="button" onClick={t.refresh} className="font-medium text-[var(--text)] underline">
        Try again
      </button>
    </p>
  );

  const adding = (
    <button type="button" onClick={() => setPicking(true)} className={cn(QUIET, panel && "-ml-1 self-start")}>
      <Plus className="h-3.5 w-3.5" aria-hidden /> Add something
    </button>
  );

  return (
    <div ref={ref} className="flex flex-col gap-2" data-testid="together">
      {!panel && (
        <div className="flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate px-1 text-base font-semibold text-[var(--text)]">{title}</h2>
          {adding}
        </div>
      )}
      {t.broken ? (
        <p className="px-1 text-sm text-[var(--text-muted)]">
          This needs a connection.{" "}
          <button type="button" onClick={t.refresh} className="font-medium text-[var(--text)] underline">
            Try again
          </button>
        </p>
      ) : two ? (
        <div className="grid grid-cols-2 items-start gap-x-8 gap-y-5">
          <div className="flex min-w-0 flex-col gap-4">
            {soon.map(draw)}
            {extra}
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            {late.map(draw)}
            {waiting}
            {might}
            {failed}
          </div>
        </div>
      ) : (
        <div className={cn("flex flex-col", panel ? "gap-2" : "gap-4")}>
          {soon.map(draw)}
          {late.map(draw)}
          {waiting}
          {extra}
          {might}
          {failed}
          {t.nothing && empty && <p className="tg-in rounded-2xl border border-dashed border-[var(--border)] px-4 py-6 text-center text-sm text-[var(--text-muted)]">{empty}</p>}
        </div>
      )}
      {!panel && t.sharedWith.length > 0 && !t.nothing && !t.more && (
        <p className="px-1 text-xs text-[var(--text-muted)]">Gathered for you: others on this page don't see your emails, files or photos.</p>
      )}
      {panel && adding}
      <Modal open={picking} onClose={() => setPicking(false)} title="Add something" widthClass="max-w-md">
        <ThingSearch
          onPick={(x) => {
            setPicking(false);
            void t.addThing(x);
          }}
          exclude={t.has}
        />
      </Modal>
    </div>
  );
}

/** Where late groups will be, at about their size. */
function Waiting({ rows }: { rows: number }) {
  return (
    <div aria-busy aria-label="Looking through your apps" className="tg-wait flex flex-col gap-4 px-1 py-2">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3">
          <span className="h-9 w-9 shrink-0 rounded-lg bg-[var(--surface-2)]" />
          <span className="flex flex-1 flex-col gap-1.5">
            <span className="h-3 rounded bg-[var(--surface-2)]" style={{ width: `${68 - i * 14}%` }} />
            <span className="h-2.5 rounded bg-[var(--surface-2)]" style={{ width: `${44 - i * 8}%` }} />
          </span>
        </div>
      ))}
    </div>
  );
}
