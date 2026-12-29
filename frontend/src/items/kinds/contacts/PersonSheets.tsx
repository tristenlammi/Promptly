import { Home, Plus, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Field, Select, TextArea, TextInput } from "@/components/shared/Field";
import { ToggleRow } from "@/components/shared/Toggle";
import { todayISO, uid } from "@/items/ui";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import type { Book } from "./book";
import { AVATAR_COLORS, buildIndex, CADENCES, displayName, linkBothWays, matches, shortName, unlinkRelationship } from "./model";
import { useWays, WAY_ICON } from "./ReachButtons";
import { wayLabel, waySentence, type Way } from "./reach";
import { ContactAvatar, REL_LABELS } from "./shared";
import { REL_TYPES, type Contact, type PagePart, type RelType } from "./types";

/* The small sheets that open from a person's page. */

interface SheetProps {
  book: Book;
  c: Contact;
  open: boolean;
  onClose: () => void;
}

/** Few enough to pick from at a glance; one chosen before stays on the list. */
const OFFERED = new Set([7, 14, 30, 90, 365]);
const CHOICE = "flex min-h-[52px] w-full items-center gap-3 rounded-2xl bg-[var(--inset)] px-4 py-2.5 text-left font-medium transition hover:bg-[var(--inset-strong)]";

// ------------------------------------------------------------------ nudges

export function NudgeSheet({ book, c, open, onClose }: SheetProps) {
  const name = shortName(c);
  const set = (days: number | null) => {
    const today = todayISO();
    book.edit(c, (x) => {
      x.cadence_days = days;
      x.cadence_since = days ? today : null;
      x.snoozed_until = null;
    });
    onClose();
    toast.success(days ? `Okay, ${CADENCES.find((k) => k.days === days)?.label.toLowerCase() ?? "now and then"}` : `No more nudges about ${name}`);
  };
  return (
    <Dialog open={open} onClose={onClose} size="sm" title={`Nudge me about ${name}`} description="Calls, emails and plans reset it by themselves.">
      <div className="flex flex-col gap-2 pb-2">
        {CADENCES.filter((k) => OFFERED.has(k.days) || k.days === c.cadence_days).map((k) => (
          <button key={k.days} type="button" aria-pressed={c.cadence_days === k.days} onClick={() => set(k.days)} className={cn(CHOICE, c.cadence_days === k.days && "shadow-[inset_0_0_0_1.5px_var(--highlight)]")}>
            {k.label}
          </button>
        ))}
        <button type="button" aria-pressed={!c.cadence_days} onClick={() => set(null)} className={cn(CHOICE, !c.cadence_days && "shadow-[inset_0_0_0_1.5px_var(--highlight)]")}>
          Never
        </button>
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------- what the page shows

const PARTS: { part: PagePart; label: string; hint: string }[] = [
  { part: "written", label: "Worth remembering", hint: "What you wrote about them" },
  { part: "photos", label: "Photos", hint: "The two of you, from Photos" },
  { part: "plans", label: "Plans", hint: "From your calendar" },
  { part: "calls", label: "Calls", hint: "On Promptly" },
  { part: "emails", label: "Emails", hint: "From your own mail" },
  { part: "files", label: "Everything else you share", hint: "Notes, files, rooms and trips" },
  { part: "family", label: "Family", hint: "The people in their life" },
];

export function PartsSheet({ book, c, open, onClose }: SheetProps) {
  const set = (part: PagePart, on: boolean) => book.edit(c, (x) => void (x.hidden_parts = on ? x.hidden_parts.filter((p) => p !== part) : [...new Set([...x.hidden_parts, part])]));
  return (
    <Dialog open={open} onClose={onClose} size="sm" title="What shows on this page" description="Only you see this page. Nothing is deleted when you put a part away.">
      <div className="flex flex-col pb-2">
        {PARTS.map((p) => (
          <ToggleRow key={p.part} title={p.label} detail={p.hint} checked={!c.hidden_parts.includes(p.part)} onChange={(v) => set(p.part, v)} />
        ))}
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------ groups

export function GroupsSheet({ book, c, open, onClose }: SheetProps) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const inHouse = book.inHouse(c);
  const set = (id: string, on: boolean) => book.edit(c, (x) => void (x.groups = on ? [...new Set([...x.groups, id])] : x.groups.filter((g) => g !== id)));
  const add = () => {
    const fresh = name.trim().slice(0, 60);
    if (!fresh) return;
    const id = uid("g");
    book.edit(c, (x, d) => {
      let g = d.groups.find((y) => y.id === id || y.name.toLowerCase() === fresh.toLowerCase());
      if (!g && d.groups.length < 200) d.groups.push((g = { id, name: fresh, color: AVATAR_COLORS[d.groups.length % AVATAR_COLORS.length], description: "" }));
      if (g && !x.groups.includes(g.id)) x.groups.push(g.id);
    });
    setName("");
  };
  return (
    <Dialog open={open} onClose={onClose} size="sm" title={`Groups for ${shortName(c)}`}>
      <div className="flex flex-col pb-2">
        {book.home && <ToggleRow
          title="House"
          detail="Everyone at home sees their name, numbers, address and birthday. What you write about them stays yours."
          leading={<Home aria-hidden className="h-5 w-5" />}
          checked={inHouse}
          disabled={busy}
          onChange={(v) => {
            setBusy(true);
            void book.setHouse(c, v).finally(() => setBusy(false));
          }}
        />}
        {book.data.groups.map((g) => (
          <ToggleRow key={g.id} title={g.name} checked={c.groups.includes(g.id)} onChange={(v) => set(g.id, v)} />
        ))}
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <TextInput aria-label="New group" placeholder="New group" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          <Button type="submit" disabled={!name.trim()}>
            Add
          </Button>
        </form>
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------- a wish

/** Words to send. It says where they go, and nothing goes before Send. */
export function WriteSheet({ c, account, open, onClose, title, start, onHelp }: { c: Contact; account: string | null; open: boolean; onClose: () => void; title: string; start: string; onHelp: () => void }) {
  const { reach, ways } = useWays(c, account);
  const [text, setText] = useState(start);
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (open) {
      setText(start);
      setAt(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const way: Way | undefined = ways[at] ?? ways[0];
  const go = async () => {
    const body = text.trim();
    if (!way) return;
    if (!body) return box.current?.focus();
    if (way.how !== "promptly") {
      onClose();
      return reach.write(way, body);
    }
    setBusy(true);
    try {
      await reach.send(way.to, body);
      onClose();
      toast.success(`Sent to ${shortName(c)}`);
    } catch (e) {
      toast.error(apiErrorMessage(e, "That didn't send. Your words are still here."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description={way ? waySentence(way) : undefined}
      footer={
        <>
          <Button leftIcon={<Sparkles className="h-4 w-4" />} onClick={onHelp}>
            Help me write
          </Button>
          <Button variant="primary" loading={busy} disabled={!way || !text.trim()} onClick={() => void go()}>
            {way?.how === "promptly" ? "Send" : way?.how === "text" ? "Open as a text" : "Open as an email"}
          </Button>
        </>
      }
    >
      <TextArea ref={box} data-autofocus rows={5} aria-label="Your message" placeholder={`Write to ${shortName(c)}`} value={text} onChange={(e) => setText(e.target.value)} className="text-[16px]" />
      {ways.length > 1 && (
        <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Where it goes">
          {ways.map((w, i) => {
            const Icon = WAY_ICON[w.how];
            return (
              <button key={`${w.how}${w.to}`} type="button" role="radio" aria-checked={i === at} className="ct-kind" onClick={() => setAt(i)}>
                <Icon className="h-4 w-4" aria-hidden /> {wayLabel(w)}
              </button>
            );
          })}
        </div>
      )}
    </Dialog>
  );
}

// ------------------------------------------------------------------ family

export function FamilySheet({ book, c, open, onClose }: SheetProps) {
  const [type, setType] = useState<RelType>("partner");
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const { item } = book;
  useEffect(() => {
    if (open) {
      setType("partner");
      setQ("");
      setPick(null);
      setLabel("");
    }
  }, [open]);
  const index = useMemo(() => (open ? buildIndex(item.data) : null), [open, item.data]);
  const hits = useMemo(() => (index && q.trim() ? item.data.contacts.filter((x) => x.id !== c.id && matches(index, x.id, q)).slice(0, 6) : []), [index, q, item.data.contacts, c.id]);
  const picked = pick ? item.data.contacts.find((x) => x.id === pick) : undefined;
  const name = shortName(c);

  const save = () => {
    const typed = q.trim();
    if (!picked && !typed) return;
    const ids = { a: uid("r"), b: uid("r") };
    const said = label.trim().slice(0, 40);
    const other = picked?.id ?? null;
    book.edit(c, (me, d) => {
      if (other) linkBothWays(d, me.id, type, other, said, ids);
      else if (me.relationships.length < 50 && !me.relationships.some((x) => x.id === ids.a)) me.relationships.push({ id: ids.a, type, contact_id: null, name: typed.slice(0, 120), label: said });
    });
    setQ("");
    setPick(null);
    setLabel("");
  };

  return (
    <Dialog open={open} onClose={onClose} title={`People in ${name}’s life`}>
      <div className="flex flex-col gap-3 pb-2">
        {c.relationships.length > 0 && (
          <ul>
            {c.relationships.map((r) => {
              const other = book.find(r.contact_id);
              const who = other ? displayName(other) : r.name;
              return (
                <li key={r.id} className="ct-ln">
                  <span className="ct-ln-main">
                    <span>
                      <b>{who}</b>
                      <small>{r.label || REL_LABELS[r.type]}</small>
                    </span>
                  </span>
                  <button type="button" className="ct-x" aria-label={`Remove ${who}`} onClick={() => item.update((d) => unlinkRelationship(d, c.id, { id: r.id, type: r.type, contact_id: r.contact_id }))}>
                    <X className="h-[17px] w-[17px]" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <Field label="Who" hint="Pick somebody you have here, or just type a name">
          <TextInput
            value={picked ? displayName(picked) : q}
            onChange={(e) => {
              setPick(null);
              setQ(e.target.value);
            }}
            placeholder="Name"
          />
        </Field>
        {!picked && hits.length > 0 && (
          <ul className="-mt-1">
            {hits.map((h) => (
              <li key={h.id}>
                <button type="button" onClick={() => setPick(h.id)} className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-2 text-left hover:bg-[var(--hover)]">
                  <ContactAvatar contact={h} size={32} />
                  <span className="truncate">{displayName(h)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label={`To ${name} they are`}>
            <Select value={type} onChange={(e) => setType(e.target.value as RelType)}>
              {REL_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t === "report" ? "Someone they lead" : t === "manager" ? "Their manager" : REL_LABELS[t]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="In your own word">
            <TextInput value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Daughter, cousin" />
          </Field>
        </div>
        <Button leftIcon={<Plus className="h-4 w-4" />} disabled={!picked && !q.trim()} onClick={save} className="self-start">
          Add
        </Button>
      </div>
    </Dialog>
  );
}
