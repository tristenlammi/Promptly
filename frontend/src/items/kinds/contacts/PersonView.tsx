import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, Ban, BellOff, Cake, CalendarDays, CalendarPlus, Check, Eye, Gift, HeartHandshake, Images, MessageCircle, Navigation, NotebookPen, Pencil, Phone, Share2, Sparkles, Star, Trash2, Unlink, UserPlus, Users, Video,
} from "lucide-react";
import { useMemo, useState, type ReactNode, type RefObject } from "react";
import { Link, useNavigate } from "react-router-dom";

import { peopleHubApi, type PersonPage, type PersonRef } from "@/api/peopleHub";
import type { RoomUser } from "@/api/rooms";
import { blockPerson, unblockPerson } from "@/components/people/blockActions";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { IconButton } from "@/components/shared/IconButton";
import { MenuButton, type MenuItem } from "@/components/shared/Menu";
import { addDays, daysBetween, todayISO } from "@/items/ui";
import { itemsApi } from "@/items/api";
import { VoicePill } from "@/rtc/ui/VoicePill";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import type { Book, Plan } from "./book";
import { DetailRows, Family } from "./Details";
import { Face, usePhotosLink } from "./FaceInPhotos";
import { isHouseOnly } from "./house";
import { LogSheet } from "./LogSheet";
import { displayName, dueOn, fmtDate, mapsHref, nextOccurrence, removeContacts, shortName, workLine, yearsOn, addressLines } from "./model";
import { FamilySheet, GroupsSheet, NudgeSheet, PartsSheet, WriteSheet } from "./PersonSheets";
import { waySentence } from "./reach";
import { callItems, HoldButton, useWays } from "./ReachButtons";
import { ContactAvatar, downloadText, safeFilename } from "./shared";
import { onDay } from "./soon";
import type { Contact, PagePart } from "./types";
import { toVCards } from "./vcard";
import { WrittenList } from "./Written";
import { planWhen, useMoments, YouAnd } from "./YouAnd";

/*
 * One person, the whole of them: the same page from whichever app you came.
 * With ``guest`` they aren't in your contacts (an account here, a face in
 * Photos): what your apps know of them shows, and one button adds them.
 */

const NONE: ReadonlySet<PagePart> = new Set();

export interface PersonViewProps {
  /** Your contacts. Without: a guest's page, opened from another app. */
  book: Book | null;
  c: Contact;
  pref: PersonRef;
  guest?: boolean;
  country: string;
  /** The page with only this person on it: Back, and their page scrolls away below. */
  onBack?: () => void;
  face?: RefObject<HTMLSpanElement>;
  ask: (prompt: string, opts?: { send?: boolean }) => void;
  onOpen?: (id: string, from: HTMLElement) => void;
  onEdit?: () => void;
  onDeleted?: () => void;
  /** A guest: into your contacts. */
  onAdd?: () => void;
}

type SheetName = "nudge" | "parts" | "groups" | "family" | "log" | "wish";

export function PersonView({ book, c, pref, guest = false, country, onBack, face, ask, onOpen, onEdit, onDeleted, onAdd }: PersonViewProps) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const item = book?.item;
  const can = !guest && !!item?.canEdit;
  const today = todayISO();
  const hidden = useMemo(() => (guest || !c.hidden_parts.length ? NONE : new Set(c.hidden_parts)), [guest, c.hidden_parts]);
  const [sheet, setSheet] = useState<SheetName | null>(null);
  const close = () => setSheet(null);

  // Who they are here, and what your apps know. Asked for again once a change
  // that decides it is saved.
  const stamp = [c.promptly_user_id, c.not_user_ids.join(), c.house_id, ...c.emails.map((e) => e.value)].join("|");
  const saved = !item || item.status !== "saving";
  const refKey = JSON.stringify(pref);
  const { data: page } = useQuery({
    queryKey: ["people-hub", "person", pref, stamp],
    queryFn: () => peopleHubApi.get(pref),
    enabled: saved,
    staleTime: 30_000,
    retry: 1,
    placeholderData: (was, q) => (q && JSON.stringify(q.queryKey[2]) === refKey ? was : undefined),
  });
  const { data: moments } = useMoments(saved && !page?.is_me ? pref : null, `${stamp}${c.interactions.length}`);

  const user: RoomUser | null = page?.user ?? book?.facts.users[c.id] ?? null;
  const me = !!page?.is_me;
  const other = user && !me ? user : null;
  const blocked = !!page?.blocked;
  const account = other && !blocked ? other.id : null;
  const callable = other && page?.can_call ? other.id : null;
  const phone = c.phones.find((p) => p.value.trim() && !/fax|pager/i.test(p.label))?.value ?? null;
  const address = c.addresses.find((a) => addressLines(a).length);
  const { reach, ways, items: wayItems } = useWays(c, account);
  const call = (a: string | null, p: string | null, video = false) => reach.call(a, p, country, video);

  const full = [c.prefix, displayName(c)].filter(Boolean).join(" ");
  const title = c.nickname || full;
  const name = shortName(c);
  const relation = c.relation || page?.label || "";
  const under = me ? "This is you" : [title === full ? "" : full, relation.toLowerCase() === title.toLowerCase() ? "" : relation, relation ? "" : workLine(c), c.pronouns].filter(Boolean).join(", ");
  const photos = usePhotosLink(item as NonNullable<typeof item>, c, full, guest || !item || isHouseOnly(c.id));

  // ---------------------------------------------------------- what's next
  const birthday = c.birthday ? nextOccurrence(c.birthday, today) : null;
  const inDays = birthday ? daysBetween(today, birthday) : null;
  const turns = c.birthday && birthday ? yearsOn(c.birthday, birthday) : null;
  const isBirthday = inDays !== null && inDays <= 14 && !me;
  const plan = !isBirthday && !hidden.has("plans") ? (moments?.coming.find((p) => daysBetween(today, p.day) <= 7) ?? null) : null;
  const gifts = hidden.has("written") ? [] : c.gifts.filter((g) => !g.done);
  const asks = hidden.has("written") ? [] : c.topics.filter((t) => !t.done);

  const id = isHouseOnly(c.id) ? "" : ` (contact id ${c.id})`;
  const help = () => {
    close();
    ask(isBirthday ? `Draft a warm birthday message for ${full}${id}. Their birthday is ${fmtDate(birthday, { year: false })}.` : `Draft a short, warm message I could send ${full}${id}, from what I know about them.`);
  };

  const remindGift = async () => {
    if (!birthday || inDays === null) return;
    // A few days before, so there's time to get something.
    const due = inDays > 7 ? addDays(birthday, -7) : inDays > 3 ? addDays(birthday, -3) : inDays > 1 ? addDays(today, 1) : today;
    try {
      const { file_id } = await itemsApi.openApp("tasks");
      await itemsApi.action(file_id, "add_tasks", { tasks: [{ title: `Get something for ${name}’s birthday`, due }] });
      toast.success(`In your tasks for ${onDay(due, today).replace(/^on /, "")}`, { action: { label: "Open", onClick: () => navigate(`/apps/tasks/${file_id}`) } });
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't add the task."));
    }
  };

  // ------------------------------------------------------- who is who, once
  const maybe = can ? page?.maybe : null;
  const same = (yes: boolean) => {
    if (!maybe || !book) return;
    const was = structuredClone(c);
    book.edit(c, (x) => {
      if (yes) Object.assign(x, { promptly_user_id: maybe.id, promptly_username: maybe.username });
      else x.not_user_ids = [...new Set([...x.not_user_ids, maybe.id])];
    });
    toast.success(yes ? `${name} is ${maybe.username} on Promptly` : "Okay, somebody else. You won't be asked again.", {
      action: {
        label: "Undo",
        onClick: () => book.edit(c, (x) => void Object.assign(x, { promptly_user_id: was.promptly_user_id, promptly_username: was.promptly_username, not_user_ids: was.not_user_ids })),
      },
    });
  };
  const notInPhotos = () => {
    const p = photos.guess?.id;
    if (p) book?.edit(c, (x) => void (x.not_user_ids = [...new Set([...x.not_user_ids, p])]));
  };

  // ------------------------------------------------------------- more
  const share = async () => {
    if (!book) return;
    const byId = new Map(book.data.contacts.map((x) => [x.id, x]));
    const card = toVCards([{ ...c, notes: "" }], [], "3.0", byId, country);
    const file = new File([card], `${safeFilename(full)}.vcf`, { type: "text/vcard" });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: full });
        return;
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
      }
    }
    downloadText(file.name, card, "text/vcard");
    toast.success("Saved as a card you can send on");
  };

  const remove = async () => {
    if (!book || !item) return;
    if (book.inHouse(c) && isHouseOnly(c.id)) {
      const ok = await confirm({ title: `Take ${name} out of House?`, message: "Everyone at home stops seeing them. You can put them back.", confirmLabel: "Take out", danger: true });
      if (ok && (await book.setHouse(c, false))) onDeleted?.();
      return;
    }
    const ok = await confirm({
      title: `Delete ${name}?`,
      message: `What you wrote about them goes too. They stay in the Trash for 30 days, so you can bring them back.${book.inHouse(c) ? " They stay in House for everyone at home." : ""}`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    const copy = structuredClone(item.data.contacts.find((x) => x.id === c.id));
    item.update((d) => removeContacts(d, new Set([c.id])));
    onDeleted?.();
    toast.success(`${name} is deleted`, {
      action: { label: "Undo", onClick: () => item.update((d) => void (!copy || d.contacts.some((x) => x.id === copy.id) || d.contacts.push(copy))) },
    });
  };

  const unblock = async () => {
    if (other && (await confirm({ title: `Unblock ${name}?`, message: "You can message and call each other again.", confirmLabel: "Unblock" }))) void unblockPerson(qc, other);
  };

  const due = c.cadence_days ? dueOn(c, today, moments?.last?.day) : null;
  const more: MenuItem[] = [
    ...(wayItems.length + (phone ? 1 : 0) > 1 ? [{ type: "label", label: "Reach them" } as MenuItem, ...wayItems, ...callItems(c, callable, call), { type: "divider" } as MenuItem] : []),
    can && { icon: Pencil, label: "Edit", onSelect: onEdit },
    !guest && { icon: Share2, label: "Share this contact", onSelect: () => void share() },
    !!account && { icon: CalendarPlus, label: "Plan something together", onSelect: () => navigate(`/calendar/?invite=${account}`, { state: { inviteUser: other } }) },
    !!account && { icon: CalendarDays, label: "Share my calendar", onSelect: () => navigate("/calendar/?share=1") },
    can && { icon: Users, label: book?.home ? "Groups and House" : "Groups", onSelect: () => setSheet("groups") },
    can && { icon: HeartHandshake, label: "People in their life", onSelect: () => setSheet("family") },
    can && { icon: NotebookPen, label: "Write down a catch-up", onSelect: () => setSheet("log") },
    can && !!(due && due <= today) && { icon: BellOff, label: "Not now, nudge me in a week", onSelect: () => book?.edit(c, (x) => void (x.snoozed_until = addDays(today, 7))) },
    can && { icon: Eye, label: "Choose what shows here", onSelect: () => setSheet("parts") },
    can && photos.any && !photos.linked && { icon: Images, label: "Find them in Photos", onSelect: photos.choose },
    can && photos.linked && { icon: Unlink, label: "Unlink from Photos", onSelect: () => void photos.unlink() },
    (can || !!other) && { type: "divider" },
    other && (blocked ? { icon: Ban, label: `Unblock ${name}`, onSelect: () => void unblock() } : { icon: Ban, label: `Block ${name}`, danger: true, onSelect: () => void blockPerson(qc, other) }),
    can && { icon: Trash2, label: "Delete", danger: true, onSelect: () => void remove() },
  ];

  const first = ways[0];
  const say = blocked ? `You blocked ${name}. Unblock them under More to write to each other.` : first && first.how !== "promptly" ? waySentence(first) : null;

  return (
    <div className="ct-person">
      {onBack && <VoicePill />}
      <div className="ct-body">
        <div className="ct-bar">
          {onBack && (
            <span data-back="">
              <IconButton label="Back" icon={ArrowLeft} onClick={onBack} />
            </span>
          )}
          {guest && !me && onAdd && (
            <Button leftIcon={<UserPlus className="h-4 w-4" />} onClick={onAdd}>
              Add to Contacts
            </Button>
          )}
          {can && (
            <button
              type="button"
              className="ui-ib ui-reach ct-star"
              data-fav={c.favorite || undefined}
              aria-pressed={c.favorite}
              aria-label="Favourite"
              title={c.favorite ? "Not a favourite any more" : "Favourite"}
              onClick={() => {
                const to = !c.favorite;
                book?.edit(c, (x) => void (x.favorite = to));
              }}
            >
              <Star className="h-5 w-5" />
            </button>
          )}
          {more.some((m) => m && !("type" in m && m.type === "divider")) && <MenuButton label="More" items={more} />}
        </div>

        <header className="ct-hero">
          <span className="ct-face" ref={face}>
            <ContactAvatar contact={c} size={124} also={page?.face || user?.avatar_url} />
          </span>
          <div>
            <h2>{title}</h2>
            {under && <p>{under}</p>}
            {!me && (
              <>
                <div className="ct-acts">
                  <HoldButton className="ct-act" data-first="" data-testid="person-message" menuLabel={`Ways to write to ${name}`} items={wayItems} disabled={!first} onPress={() => first && reach.write(first)}>
                    <MessageCircle className="h-5 w-5" aria-hidden /> Message
                  </HoldButton>
                  <HoldButton className="ct-act" data-testid="person-call" menuLabel={`Ways to call ${name}`} items={callItems(c, callable, call)} disabled={!callable && !phone} onPress={() => call(callable, phone)}>
                    <Phone className="h-5 w-5" aria-hidden /> Call
                  </HoldButton>
                  <button type="button" className="ct-act" data-testid="person-video-call" disabled={!callable} onClick={() => call(callable, null, true)}>
                    <Video className="h-5 w-5" aria-hidden /> Video
                  </button>
                  <button type="button" className="ct-act" disabled={!address} onClick={() => address && navigate(mapsHref(address))}>
                    <Navigation className="h-5 w-5" aria-hidden /> Go there
                  </button>
                </div>
                {say && <p className="ct-quiet">{say}</p>}
              </>
            )}
          </div>
        </header>

        {maybe && (
          <Question picture={<ContactAvatar contact={{ ...c, id: maybe.id, photo: null }} size={48} linked={false} also={maybe.avatar_url} />} title={`Is this the same ${name}?`} small={`${maybe.username} on Promptly. Then you can write and call right here.`} yes="Yes, that’s them" no="Somebody else" onYes={() => same(true)} onNo={() => same(false)} />
        )}
        {!maybe && can && photos.guess && (
          <Question
            picture={<Face src={photos.guess.cover} size={48} />}
            title={`Is this ${name} in your photos?`}
            small={`${photos.guess.photos.toLocaleString()} ${photos.guess.photos === 1 ? "photo" : "photos"}`}
            yes="Yes, that’s them"
            no="Somebody else"
            onYes={() => photos.guess && void photos.linkTo(photos.guess)}
            onNo={notInPhotos}
          />
        )}

        {isBirthday && birthday ? (
          <div className="ct-next">
            <div className="ct-next-top">
              <Cake aria-hidden className="h-[26px] w-[26px]" />
              <span>
                <b>Birthday {onDay(birthday, today)}</b>
                <span className="ct-small">{[fmtDate(birthday, { year: false }), turns ? `turning ${turns}` : ""].filter(Boolean).join(", ")}</span>
              </span>
            </div>
            {gifts.length > 0 && (
              <ul aria-label="Gift ideas">
                {gifts.slice(0, 3).map((g) => (
                  <li key={g.id}>
                    <Gift aria-hidden className="h-4 w-4" /> <span>{g.text}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="ct-btns">
              {first && <Button onClick={() => setSheet("wish")}>Write a wish</Button>}
              {(inDays ?? 0) > 0 && <Button onClick={() => void remindGift()}>Gift reminder</Button>}
            </div>
          </div>
        ) : (
          plan && <NextPlan plan={plan} name={name} asks={asks.map((a) => a.text)} today={today} onBrief={guest ? undefined : () => ask(`What should I know before I see ${full}${id} ${onDay(plan.day, today)}?`)} />
        )}

        <div className="ct-two">
          <div>
            {!guest && book && !hidden.has("written") && (can || c.remember.length + c.topics.length + c.gifts.length > 0 || c.notes || c.met_how) && (
              <section className="ct-sec">
                <h3>Worth remembering</h3>
                <WrittenList book={book} c={c} onEditMet={() => onEdit?.()} />
              </section>
            )}
            {!me && <YouAnd book={book} c={c} guest={guest} page={page} moments={moments} hidden={hidden} nextPlan={plan?.id ?? null} />}
          </div>
          <div>
            {(!guest || user) && (
              <section className="ct-sec">
                <h3>
                  Details
                  {can && (
                    <button type="button" onClick={onEdit}>
                      Edit
                    </button>
                  )}
                </h3>
                <DetailRows book={guest ? null : book} c={c} country={country} username={other?.username ?? null} lastDay={moments?.last?.day ?? null} onNudge={() => setSheet("nudge")} onEmail={(to) => void reach.email([to])} />
              </section>
            )}
            {book && !hidden.has("family") && <Family book={book} c={c} onOpen={(to, from) => onOpen?.(to, from)} onAdd={() => setSheet("family")} />}
          </div>
        </div>
      </div>

      {book && !guest && (
        <>
          <NudgeSheet book={book} c={c} open={sheet === "nudge"} onClose={close} />
          <PartsSheet book={book} c={c} open={sheet === "parts"} onClose={close} />
          <GroupsSheet book={book} c={c} open={sheet === "groups"} onClose={close} />
          <FamilySheet book={book} c={c} open={sheet === "family"} onClose={close} />
          <LogSheet book={book} c={c} open={sheet === "log"} onClose={close} />
          {photos.ui}
        </>
      )}
      <WriteSheet c={c} account={account} open={sheet === "wish"} onClose={close} title={`A wish for ${name}`} start={`Happy birthday${c.nickname || c.first ? ` ${name}` : ""}!`} onHelp={help} />
    </div>
  );
}

function NextPlan({ plan, name, asks, today, onBrief }: { plan: Plan; name: string; asks: string[]; today: string; onBrief?: () => void }) {
  return (
    <div className="ct-next">
      <Link to={plan.url} className="ct-next-top">
        <CalendarDays aria-hidden className="h-[26px] w-[26px]" />
        <span>
          <b>{plan.title}</b>
          <span className="ct-small">{[planWhen(plan, today), plan.place].filter(Boolean).join(", ")}</span>
        </span>
      </Link>
      {asks.length > 0 && (
        <ul aria-label={`To ask ${name}`}>
          {asks.slice(0, 3).map((a) => (
            <li key={a}>
              <MessageCircle aria-hidden className="h-4 w-4" /> <span>{a}</span>
            </li>
          ))}
        </ul>
      )}
      {onBrief && (
        <div className="ct-btns">
          <Button leftIcon={<Sparkles className="h-4 w-4" />} onClick={onBrief}>
            What should I know before?
          </Button>
        </div>
      )}
    </div>
  );
}

/** Asked once; the answer is remembered. */
function Question({ picture, title, small, yes, no, onYes, onNo }: { picture: ReactNode; title: string; small: string; yes: string; no: string; onYes: () => void; onNo: () => void }) {
  return (
    <div className="ct-next" role="group" aria-label={title}>
      <div className="ct-next-top">
        {picture}
        <span>
          <b>{title}</b>
          <span className="ct-small">{small}</span>
        </span>
      </div>
      <div className="ct-btns">
        <Button onClick={onNo}>{no}</Button>
        <Button leftIcon={<Check className="h-4 w-4" />} onClick={onYes}>
          {yes}
        </Button>
      </div>
    </div>
  );
}

export type { PersonPage };
