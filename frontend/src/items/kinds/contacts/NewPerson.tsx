import { Camera, FileUp, Smartphone, SlidersHorizontal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { TextArea } from "@/components/shared/Field";
import { todayISO, uid } from "@/items/ui";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import type { Book } from "./book";
import { clampImport, importName, type ImportContact } from "./importing";
import { blankContact, displayName, DupeIndex, fmtDate, addressLines } from "./model";
import { fromPhone, phonePicker } from "./phonePicker";
import { readPerson, splitName, type ReadPerson } from "./readPerson";
import { ContactAvatar } from "./shared";
import type { Contact } from "./types";

/*
 * Somebody new, without a form: a typed or pasted line that is read as you
 * type, people picked on the phone, a file, or a photo of a business card.
 * Somebody you have already gets the new details instead of a second page.
 */

/** What was read, as a contact. */
export function toContact(p: ReadPerson, defaults: Partial<Contact> = {}): Contact {
  const c = clampImport(p) ?? {};
  const { full_name, dates, relationships, groups: _groups, import_ref: _ref, ...rest } = c;
  const today = todayISO();
  const name = c.first || c.last ? {} : full_name ? splitName(full_name) : {};
  return blankContact({
    ...defaults,
    ...(rest as Partial<Contact>),
    ...name,
    relation: (p.relation ?? "").slice(0, 40),
    remember: (p.remember ?? []).slice(0, 100).map((text) => ({ id: uid("r"), text: text.slice(0, 500), done: false, added: today })),
    dates: (dates ?? []).map((d) => ({ id: uid("d"), ...d, remind: true })),
    relationships: (relationships ?? []).map((r) => ({ id: uid("r"), ...r, contact_id: null })),
  });
}

/** Everything that was understood, one line. */
function understood(p: ReadPerson): string {
  return [
    p.relation,
    [p.title, p.company].filter(Boolean).join(", "),
    ...(p.phones ?? []).map((x) => x.value),
    ...(p.emails ?? []).map((x) => x.value),
    ...(p.addresses ?? []).map((a) => addressLines(a).join(", ")),
    p.birthday ? `Birthday ${fmtDate(p.birthday)}` : "",
    ...(p.remember ?? []),
    p.notes,
  ]
    .filter(Boolean)
    .join(", ");
}

const nobody = (p: ReadPerson) => !p.first && !p.last && !p.full_name && !p.nickname && !p.company && !p.phones?.length && !p.emails?.length;

export function NewPerson({
  book,
  open,
  onClose,
  country,
  start,
  known,
  onAdded,
  onImport,
  onForm,
  onCard,
}: {
  book: Book;
  open: boolean;
  onClose: () => void;
  country: string;
  /** A line to start with. */
  start: string;
  /** Known about them already: their account, a face's name. */
  known: Partial<Contact> | null;
  onAdded: (id: string, fresh: boolean) => void;
  /** People picked on the phone, or nothing: choose a file. */
  onImport: (people?: ImportContact[]) => void;
  onForm: (initial: Partial<Contact>) => void;
  onCard: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (open) setText(start);
  }, [open, start]);

  const { item } = book;
  const p = useMemo<ReadPerson>(() => readPerson(text), [text]);
  const empty = nobody(p);
  const dupes = useMemo(() => (open ? new DupeIndex(item.data.contacts, country) : null), [open, item.data.contacts, country]);
  // Only ever by a number, an address or their account, never by a name.
  const have = useMemo(() => {
    if (known?.promptly_user_id) {
      const same = item.data.contacts.find((c) => c.promptly_user_id === known.promptly_user_id);
      if (same) return same;
    }
    const id = empty ? null : dupes?.match(p)?.id;
    return id ? book.find(id) : undefined;
  }, [dupes, empty, p, known, item.data.contacts, book]);
  const face = useMemo(() => (empty ? null : have ?? { ...toContact(p, known ?? {}), id: "new" }), [empty, have, p, known]);

  const add = async () => {
    if (empty) return box.current?.focus();
    if (have) {
      const c = clampImport(p);
      setBusy(true);
      try {
        await item.runAction("add_contacts", { contacts: [{ ...c, relation: p.relation ?? "", remember: p.remember ?? [] }], on_duplicate: "merge" });
        if (known?.promptly_user_id && !have.promptly_user_id) book.edit(have, (x) => void Object.assign(x, { promptly_user_id: known.promptly_user_id, promptly_username: known.promptly_username ?? "" }));
        toast.success(`Added to ${displayName(have)}`);
        onAdded(have.id, false);
      } catch (e) {
        toast.error(apiErrorMessage(e, "Couldn't add that. Your words are still here."));
      } finally {
        setBusy(false);
      }
      return;
    }
    const c = toContact(p, { cadence_days: item.data.settings.default_cadence_days, cadence_since: item.data.settings.default_cadence_days ? todayISO() : null, ...known });
    item.update((d) => {
      if (!d.contacts.some((x) => x.id === c.id)) d.contacts.push(structuredClone(c));
    });
    toast.success(`${displayName(c)} is in your contacts`, { action: { label: "Undo", onClick: () => item.update((d) => void (d.contacts = d.contacts.filter((x) => x.id !== c.id))) } });
    onAdded(c.id, true);
  };

  const pick = async () => {
    try {
      const people = await fromPhone();
      if (people.length) onImport(people);
    } catch {
      toast.error("Your phone didn't open its contacts. A file works too.");
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New person"
      description="Type or paste anything about them."
      footer={
        <Button variant="primary" loading={busy} disabled={empty} onClick={() => void add()}>
          {have ? "Add to them" : "Add"}
        </Button>
      }
    >
      <TextArea
        ref={box}
        data-autofocus
        rows={3}
        className="text-[16px]"
        aria-label="About them"
        placeholder="Nina, 0412 555 777, met at swimming"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void add();
          }
        }}
      />
      {face && (
        <div className="ct-read" data-testid="new-person-read" aria-live="polite">
          <ContactAvatar contact={face} size={52} />
          <div>
            <b>{have ? displayName(have) : importName(p)}</b>
            {have && <small>You have them already. This is added to their page.</small>}
            {understood(p) && <small>{understood(p)}</small>}
          </div>
        </div>
      )}
      {!text.trim() && (
        <div className="mt-4 flex flex-col">
          {phonePicker() && (
            <Way icon={Smartphone} title="Pick from your phone" small="Only the people you choose are brought in" onClick={() => void pick()} />
          )}
          <Way icon={FileUp} title="From a file" small="From an iPhone, Google or Outlook" onClick={() => onImport()} />
          <Way icon={Camera} title="From a business card" small="Take a photo of it in Ask" onClick={onCard} />
          <Way icon={SlidersHorizontal} title="Fill it in yourself" small="Every detail there is" onClick={() => onForm(known ?? {})} />
        </div>
      )}
    </Dialog>
  );
}

function Way({ icon: Icon, title, small, onClick }: { icon: typeof Camera; title: string; small: string; onClick: () => void }) {
  return (
    <div className="ct-ln">
      <button type="button" className="ct-ln-main" onClick={onClick}>
        <Icon aria-hidden className="h-5 w-5" />
        <span>
          <b>{title}</b>
          <small>{small}</small>
        </span>
      </button>
    </div>
  );
}
