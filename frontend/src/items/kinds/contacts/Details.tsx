import { AtSign, Bell, Briefcase, Cake, CalendarHeart, Copy, Globe, Home, Mail, MapPin, Phone, type LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";

import { TagChips } from "@/components/tags/TagPicker";
import { toast } from "@/store/toastStore";

import type { Book } from "./book";
import { addressLines, cadenceLabel, displayName, fmtDate, lastContacted, mapsHref, shortName, telHref, webHref, workLine } from "./model";
import { ContactAvatar, REL_LABELS } from "./shared";
import { howLong } from "./soon";
import type { Contact } from "./types";
import { daysBetween, todayISO } from "@/items/ui";

/* Everything in their card. A row does the obvious thing (calls, writes,
 * shows the way), the little button at its end copies it. */

const cap = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);

export function DetailRows({
  book,
  c,
  country,
  username,
  lastDay,
  onNudge,
  onEmail,
}: {
  book: Book | null;
  c: Contact;
  country: string;
  /** Their name on Promptly. */
  username: string | null;
  lastDay: string | null;
  onNudge: () => void;
  onEmail: (to: string) => void;
}) {
  const today = todayISO();
  const last = lastContacted(c, lastDay);
  const ago = last ? daysBetween(last, today) : null;
  const can = !!book?.item.canEdit;
  const work = workLine(c);
  return (
    <>
      {c.phones.map((p, i) => (
        <Row key={`p${i}`} icon={Phone} title={p.value} small={cap(p.label || "phone")} href={telHref(p.value, country)} copy={p.value} />
      ))}
      {c.emails.map((e, i) => (
        <Row key={`e${i}`} icon={Mail} title={e.value} small={cap(e.label || "email")} onClick={() => onEmail(e.value)} copy={e.value} />
      ))}
      {c.addresses.map((a, i) => {
        const line = addressLines(a).join(", ");
        return line ? <Row key={`a${i}`} icon={MapPin} title={line} small={cap(a.label || "address")} to={mapsHref(a)} copy={line} /> : null;
      })}
      {c.birthday && <Row icon={Cake} title={fmtDate(c.birthday)} small="Birthday" copy={fmtDate(c.birthday)} />}
      {c.dates.map((d) => (
        <Row key={d.id} icon={CalendarHeart} title={fmtDate(d.date)} small={d.label || "Anniversary"} copy={fmtDate(d.date)} />
      ))}
      {work && <Row icon={Briefcase} title={work} small={c.department || "Work"} copy={work} />}
      {c.websites.map((w, i) => (
        <Row key={`w${i}`} icon={Globe} title={w.value.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")} small={cap(w.label || "website")} href={webHref(w.label, w.value)} outside copy={w.value} />
      ))}
      {username && <Row icon={AtSign} title={username} small="On Promptly" copy={username} />}
      {book?.inHouse(c) && <Row icon={Home} title="In House" small="Everyone at home sees these details. What you write about them stays yours." />}
      {can && (
        <Row
          icon={Bell}
          title={c.cadence_days ? cadenceLabel(c.cadence_days) : "No nudges"}
          small={
            c.cadence_days
              ? `Nudge me to get in touch.${ago === null ? "" : ago <= 0 ? " Last time was today" : ` Last time was ${howLong(ago)} ago`}`
              : "Tap to be nudged when it’s been a while"
          }
          onClick={onNudge}
        />
      )}
      {c.tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-3">
          <TagChips names={c.tags} />
        </div>
      )}
    </>
  );
}

function Row({ icon: Icon, title, small, href, to, onClick, copy, outside }: { icon: LucideIcon; title: string; small: string; href?: string; to?: string; onClick?: () => void; copy?: string; outside?: boolean }) {
  const inner = (
    <>
      <Icon aria-hidden className="h-5 w-5" />
      <span>
        <b>{title}</b>
        <small>{small}</small>
      </span>
    </>
  );
  return (
    <div className="ct-ln">
      {to ? (
        <Link to={to} className="ct-ln-main">
          {inner}
        </Link>
      ) : href ? (
        <a href={href} className="ct-ln-main" {...(outside ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
          {inner}
        </a>
      ) : onClick ? (
        <button type="button" className="ct-ln-main" onClick={onClick}>
          {inner}
        </button>
      ) : (
        <div className="ct-ln-main">{inner}</div>
      )}
      {copy && (
        <button
          type="button"
          className="ct-x"
          aria-label={`Copy ${title}`}
          title="Copy"
          onClick={() =>
            void navigator.clipboard
              ?.writeText(copy)
              .then(() => toast.success("Copied"))
              .catch(() => toast.error("Couldn't copy that."))
          }
        >
          <Copy className="h-[17px] w-[17px]" />
        </button>
      )}
    </div>
  );
}

/** The people in their life, as faces. */
export function Family({ book, c, onOpen, onAdd }: { book: Book; c: Contact; onOpen: (id: string, from: HTMLElement) => void; onAdd: () => void }) {
  if (!c.relationships.length) return null;
  return (
    <section className="ct-sec">
      <h3>
        {c.relationships.every((r) => ["friend", "colleague", "manager", "report", "other"].includes(r.type)) ? "People they know" : "Family"}
        {book.item.canEdit && (
          <button type="button" onClick={onAdd}>
            Change
          </button>
        )}
      </h3>
      <div className="ct-fam">
        {c.relationships.map((r) => {
          const other = book.find(r.contact_id);
          const says = cap(r.label || REL_LABELS[r.type]);
          if (!other)
            return (
              <div key={r.id}>
                <span className="ct-av" style={{ width: 54, height: 54, fontSize: 19, "--who": "var(--text-muted)" } as React.CSSProperties} aria-hidden>
                  {(r.name[0] ?? "?").toUpperCase()}
                </span>
                <span>{r.name}</span>
                <small>{says}</small>
              </div>
            );
          return (
            <button key={r.id} type="button" aria-label={`${displayName(other)}, ${says}`} onClick={(e) => onOpen(other.id, e.currentTarget.querySelector<HTMLElement>(".ct-face") ?? e.currentTarget)}>
              <span className="ct-face">
                <ContactAvatar contact={other} size={54} also={book.facts.users[other.id]?.avatar_url} />
              </span>
              <span>{shortName(other)}</span>
              <small>{says}</small>
            </button>
          );
        })}
      </div>
    </section>
  );
}
