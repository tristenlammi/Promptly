import { Bell, CheckSquare, Copy, Download, FileUp, Pencil, Plus, Sparkles, Trash2, UserPlus, Users, WandSparkles } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { useAskPage } from "@/components/ask/context";
import { TopNav } from "@/components/layout/TopNav";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { IconButton } from "@/components/shared/IconButton";
import { MenuButton, type MenuItem } from "@/components/shared/Menu";
import { promptText } from "@/components/shared/PromptDialog";
import type { ItemViewProps } from "@/items/types";
import { todayISO, uid, useWidth } from "@/items/ui";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { askContacts } from "./ask";
import { useBook } from "./book";
import { ContactForm } from "./ContactForm";
import { glide } from "./glide";
import { GroupChat, split as splitGroup } from "./GroupChat";
import { ImportSheet } from "./ImportSheet";
import type { ImportContact } from "./importing";
import { EVERYONE, HOUSE, List, type ListTab } from "./List";
import { AVATAR_COLORS, buildIndex, displayName, matches, shortName, sortContacts } from "./model";
import { NewPerson } from "./NewPerson";
import { PersonView } from "./PersonView";
import { SelectionBar } from "./Selection";
import { sheetOpen, typingTarget, useHomeCountry } from "./shared";
import { soonLines, twice, type Twice } from "./soon";
import { DuplicatesSheet, ExportSheet, SettingsSheet } from "./ToolSheets";
import { useAskedSettings } from "@/settings/asked";
import type { Contact, ContactsData } from "./types";

/*
 * Contacts: everyone you know, and one page for each of them. On a computer
 * the list and the page lie side by side; on a phone the page comes over the
 * list, and the face glides from the one onto the other.
 */

/** From here on there is room for both. */
const BOTH = 820;

// Where the list was and who was open, for coming back.
const lastOffset = new Map<string, number>();
const lastShown = new Map<string, string>();

/** A tab for a group nobody made yet. */
const NEW = "new:";
const USUAL = ["Family", "Friends"];

type Sheet = "new" | "import" | "export" | "twice" | "settings" | "chat" | null;

export function ContactsPage({ item, isPhone, ask, doc, shell }: ItemViewProps<ContactsData>) {
  const book = useBook(item);
  const { data, facts } = book;
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const today = todayISO();
  const country = useHomeCountry(item);
  const can = item.canEdit;

  const [rootRef, width] = useWidth();
  const both = !isPhone && (width === 0 || width >= BOTH);
  const [sheet, setSheet] = useState<Sheet>(null);
  useAskedSettings(() => setSheet("settings"));
  const [start, setStart] = useState<{ line: string; known: Partial<Contact> | null }>({ line: "", known: null });
  const [picks, setPicks] = useState<ImportContact[] | null>(null);
  const [form, setForm] = useState<{ id: string | null; initial?: Partial<Contact> } | null>(null);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<string>(EVERYONE);
  const [fresh, setFresh] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  /** Choosing people for this group (a tab's id). */
  const [adding, setAdding] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const face = useRef<HTMLSpanElement>(null);

  // ------------------------------------------------------------- the list
  const tabs = useMemo<ListTab[]>(() => {
    const own = [...data.groups];
    const usual = USUAL.map((label) => {
      const at = own.findIndex((g) => g.name.toLowerCase() === label.toLowerCase());
      return at < 0 ? { id: `${NEW}${label}`, label } : { id: own[at].id, label: own.splice(at, 1)[0].name };
    });
    return [{ id: EVERYONE, label: "Everyone" }, ...usual, ...(book.home ? [{ id: HOUSE, label: "House" }] : []), ...own.map((g) => ({ id: g.id, label: g.name }))];
  }, [data.groups, book.home]);
  // A group that was made or taken away while its tab was open.
  const here = tabs.find((t) => t.id === tab) ?? tabs.find((t) => tab.startsWith(NEW) && t.label === tab.slice(NEW.length)) ?? tabs[0];
  const isIn = useCallback((c: Contact, id: string) => id === EVERYONE || (id === HOUSE ? book.inHouse(c) : c.groups.includes(id)), [book]);
  const index = useMemo(() => buildIndex(data), [data]);
  const sorted = useMemo(() => sortContacts(data.contacts, data.settings.sort_by), [data.contacts, data.settings.sort_by]);
  const searching = !!query.trim();
  const group = useMemo(() => sorted.filter((c) => isIn(c, here.id)), [sorted, isIn, here.id]);
  const list = useMemo(() => {
    if (adding !== null) return sorted.filter((c) => !isIn(c, adding) && (!searching || matches(index, c.id, query)));
    return searching ? sorted.filter((c) => matches(index, c.id, query)) : group;
  }, [adding, sorted, isIn, searching, index, query, group]);
  const soon = useMemo(() => soonLines({ data, facts }, today), [data, facts, today]);
  const twin = useMemo(() => (can ? twice({ data, item }, country) : null), [can, data, item, country]);

  // ------------------------------------------------- whose page is open
  const asked = params.get("c") ?? params.get("contact");
  const [shown, setShown] = useState<string | null>(asked);
  // Here from another app: Back goes back to it.
  const pushed = useRef(!!asked && !!(window.history.state as { idx?: number } | null)?.idx);
  const origin = useRef<HTMLElement | null>(null);
  const moved = useRef(false);
  const settled = useRef(asked);

  // A browser that animates its own Back has done the moving already.
  useEffect(() => {
    const on = (e: PopStateEvent) => void (moved.current = !!(e as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition);
    window.addEventListener("popstate", on, true);
    return () => window.removeEventListener("popstate", on, true);
  }, []);

  const faceInList = (id: string | null) => {
    const all = id ? [...(listRef.current?.querySelectorAll<HTMLElement>(`[data-face="${CSS.escape(id)}"]`) ?? [])] : [];
    const box = listRef.current?.getBoundingClientRect();
    return all.find((el) => {
      const r = el.getBoundingClientRect();
      return box && r.bottom > box.top + 60 && r.top < box.bottom;
    });
  };
  useEffect(() => {
    if (settled.current === asked) return;
    const was = settled.current;
    settled.current = asked;
    const from = origin.current;
    origin.current = null;
    const change = () => setShown(asked);
    const by = moved.current;
    moved.current = false;
    if (by) change();
    else if (asked) glide(change, () => from ?? faceInList(asked), () => face.current);
    else glide(change, () => face.current, () => faceInList(book.find(was)?.id ?? was));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);

  const open = useCallback(
    (id: string | null, from?: HTMLElement | null) => {
      origin.current = from ?? null;
      const p = new URLSearchParams(window.location.search);
      p.delete("contact");
      if (id) p.set("c", id);
      else p.delete("c");
      const push = !!id && !both;
      if (push) pushed.current = true;
      setParams(p, { replace: !push });
    },
    [both, setParams],
  );
  const back = useCallback(() => {
    if (pushed.current) {
      pushed.current = false;
      navigate(-1);
    } else open(null);
  }, [navigate, open]);

  // Side by side somebody is always open: who you had last, else who is on top.
  const rest = useMemo(() => {
    if (!both || shown) return null;
    const last = lastShown.get(item.fileId);
    return (last && book.find(last)?.id) || soon[0]?.c.id || sorted.find((c) => c.favorite)?.id || sorted[0]?.id || null;
  }, [both, shown, item.fileId, book, soon, sorted]);
  const at = shown ?? rest;
  const person = book.find(at);
  // Everybody's page starts at the top, before the face is asked where it goes.
  const pane = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (pane.current) pane.current.scrollTop = 0;
  }, [at]);
  useEffect(() => {
    if (shown) lastShown.set(item.fileId, shown);
  }, [shown, item.fileId]);
  useAskPage(askContacts(item.fileId, person && (shown || both) ? { id: person.id, name: displayName(person) } : null));

  // Coming back to the list where it was.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = lastOffset.get(item.fileId) ?? 0;
    const on = () => void lastOffset.set(item.fileId, el.scrollTop);
    el.addEventListener("scroll", on, { passive: true });
    return () => el.removeEventListener("scroll", on);
  }, [item.fileId, both]);

  // ------------------------------------------------------------ new people
  const add = useCallback((line = "", known: Partial<Contact> | null = null) => {
    setStart({ line, known });
    setSheet("new");
  }, []);
  // "Add to Contacts" from somebody's page in another app.
  useEffect(() => {
    const said = (location.state as { add?: Partial<Contact> } | null)?.add;
    if (!said || !can) return;
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
    add([said.first, said.last].filter(Boolean).join(" "), said);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);
  const added = (id: string, isNew: boolean) => {
    setSheet(null);
    setQuery("");
    setTab(EVERYONE);
    if (isNew) {
      setFresh(id);
      window.setTimeout(() => setFresh((f) => (f === id ? null : f)), 2600);
    }
    open(id);
  };

  // ---------------------------------------------------------------- groups
  /** The group behind a tab, made now if it isn't there yet. */
  const makeGroup = (d: ContactsData, t: ListTab, id: string) => {
    if (!t.id.startsWith(NEW)) return t.id;
    let g = d.groups.find((x) => x.name.toLowerCase() === t.label.toLowerCase());
    if (!g) d.groups.push((g = { id, name: t.label, color: AVATAR_COLORS[d.groups.length % AVATAR_COLORS.length], description: "" }));
    return g.id;
  };
  const putIn = async () => {
    const to = tabs.find((t) => t.id === adding);
    const ids = picked ?? new Set<string>();
    const people = data.contacts.filter((c) => ids.has(c.id));
    setAdding(null);
    setPicked(null);
    setQuery("");
    if (!to || !people.length) return;
    if (to.id === HOUSE) {
      let n = 0;
      for (const c of people) if (await book.setHouse(c, true)) n++;
      if (n) toast.success(`${n === 1 ? shortName(people[0]) : `${n} people`} in House. Everyone at home sees ${n === 1 ? "them" : "them all"} now.`);
      return;
    }
    const gid = uid("g");
    const now = new Date().toISOString();
    item.update((d) => {
      const id = makeGroup(d, to, gid);
      for (const c of d.contacts)
        if (ids.has(c.id) && !c.groups.includes(id)) {
          c.groups.push(id);
          c.updated_at = now;
        }
    });
    // House people you have written nothing about get a contact of yours for it.
    for (const c of people) if (!item.data.contacts.some((x) => x.id === c.id)) book.edit(c, (x, d) => void x.groups.push(makeGroup(d, to, gid)));
    setTab(to.id.startsWith(NEW) ? gid : to.id);
  };
  const newGroup = async () => {
    const name = (await promptText({ title: "New group", placeholder: "Book club", confirmLabel: "Next" }))?.trim().slice(0, 60);
    if (!name) return;
    const same = data.groups.find((g) => g.name.toLowerCase() === name.toLowerCase());
    const id = same?.id ?? uid("g");
    if (!same)
      item.update((d) => {
        if (d.groups.length < 200 && !d.groups.some((g) => g.id === id)) d.groups.push({ id, name, color: AVATAR_COLORS[d.groups.length % AVATAR_COLORS.length], description: "" });
      });
    setTab(id);
    setAdding(id);
    setPicked(new Set());
  };
  const choose = (id: string) => {
    setAdding(id);
    setPicked(new Set());
    listRef.current?.scrollTo({ top: 0 });
  };
  const real = data.groups.find((g) => g.id === here.id);
  const renameGroup = async () => {
    if (!real) return;
    const name = (await promptText({ title: "Rename the group", initialValue: real.name, confirmLabel: "Rename" }))?.trim().slice(0, 60);
    if (!name || name === real.name) return;
    if (data.groups.some((g) => g.id !== real.id && g.name.toLowerCase() === name.toLowerCase())) return void toast.error("There is a group with that name already.");
    item.update((d) => d.groups.forEach((g) => g.id === real.id && (g.name = name)));
  };
  const dropGroup = async () => {
    if (!real) return;
    if (!(await confirm({ title: `Delete the group ${real.name}?`, message: "The people in it stay in your contacts.", confirmLabel: "Delete the group", danger: true }))) return;
    const was = structuredClone(real);
    const members = new Set(data.contacts.filter((c) => c.groups.includes(real.id)).map((c) => c.id));
    item.update((d) => {
      d.groups = d.groups.filter((g) => g.id !== was.id);
      for (const c of d.contacts) if (c.groups.includes(was.id)) c.groups = c.groups.filter((g) => g !== was.id);
    });
    setTab(EVERYONE);
    toast.success(`${was.name} is deleted`, {
      action: {
        label: "Undo",
        onClick: () =>
          item.update((d) => {
            if (!d.groups.some((g) => g.id === was.id)) d.groups.push(was);
            for (const c of d.contacts) if (members.has(c.id) && !c.groups.includes(was.id)) c.groups.push(was.id);
          }),
      },
    });
  };
  const groupMenu: MenuItem[] =
    here.id === EVERYONE || !can
      ? []
      : [
          { id: "add", icon: UserPlus, label: "Add people", onSelect: () => choose(here.id) },
          ...(real
            ? ([
                { icon: Pencil, label: "Rename", onSelect: () => void renameGroup() },
                { icon: Trash2, label: "Delete the group", danger: true, onSelect: () => void dropGroup() },
              ] as MenuItem[])
            : []),
        ];
  const plan = () => {
    const { here: on, mail, neither } = splitGroup(group, facts.users);
    if (!on.length && !mail.length) return void toast.error(`Nobody in ${here.label} is on Promptly or has an email address here.`);
    if (neither.length) toast.info(`${neither.length === 1 ? `${shortName(neither[0])} has` : `${neither.length} people have`} no account or email address here, so tell them yourself.`);
    navigate(`/calendar/?invite=${on.map((o) => o.user.id).join(",") || "email"}`, { state: { inviteUsers: on.map((o) => o.user), inviteEmails: mail.map((c) => c.emails.find((e) => e.value.trim())?.value) } });
  };

  // ------------------------------------------------------------ here twice
  const join = async (t: Twice) => {
    if (joining) return;
    setJoining(true);
    const name = shortName(t.keep);
    try {
      if (t.house) {
        const card = t.others[0].house_id;
        book.edit(t.keep, (x) => void (x.house_id = card));
        toast.success(`${name} is here once now`, { action: { label: "Undo", onClick: () => book.edit(t.keep, (x) => void (x.house_id = "")) } });
        return;
      }
      const ids = new Set([t.keep.id, ...t.others.map((o) => o.id)]);
      const before = structuredClone(item.data.contacts.filter((c) => ids.has(c.id) || c.relationships.some((r) => r.contact_id && ids.has(r.contact_id))));
      await item.runAction("merge_contacts", { keep_id: t.keep.id, merge_ids: t.others.map((o) => o.id) });
      toast.success(`${name} is here once now`, {
        action: {
          label: "Undo",
          onClick: () =>
            item.update((d) => {
              for (const was of before) {
                const i = d.contacts.findIndex((x) => x.id === was.id);
                if (i < 0) d.contacts.push(structuredClone(was));
                else if (ids.has(was.id)) d.contacts[i] = structuredClone(was);
                else d.contacts[i].relationships = structuredClone(was.relationships);
              }
              // Or they would be offered to be joined again at once.
              const [a, b] = [...ids].sort();
              d.settings.not_duplicates = [...new Set([...d.settings.not_duplicates, `${a}|${b}`])].slice(-5000);
            }),
        },
      });
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't join them. Nothing was changed."));
    } finally {
      setJoining(false);
    }
  };
  const lookAtTwin = async () => {
    if (!twin?.house) return setSheet("twice");
    const other = twin.others[0];
    const ok = await confirm({ title: `Keep both?`, message: `${displayName(twin.keep)} stays twice: once in your own contacts and once in House. You won’t be asked again.`, confirmLabel: "Keep both", cancelLabel: "Cancel" });
    if (ok) item.update((d) => void d.settings.not_duplicates.push([twin.keep.id, other.id].sort().join("|")));
  };

  // -------------------------------------------------------------- the rest
  const pick = useCallback((id: string) => {
    setPicked((cur) => {
      const next = new Set(cur ?? []);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  const stopPicking = () => {
    setPicked(null);
    setAdding(null);
  };
  const live = useMemo(() => {
    if (!picked) return null;
    const ids = new Set(data.contacts.map((c) => c.id));
    return [...picked].every((id) => ids.has(id)) ? picked : new Set([...picked].filter((id) => ids.has(id)));
  }, [picked, data.contacts]);

  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typingTarget(e) || sheetOpen() || sheet || form) return;
    if (e.key === "Escape" && picked) return stopPicking();
    if (e.key === "/") {
      e.preventDefault();
      searchRef.current?.focus();
    } else if (e.key === "n" && can) {
      e.preventDefault();
      add();
    } else if ((e.key === "j" || e.key === "k") && both && list.length) {
      const i = list.findIndex((c) => c.id === person?.id);
      const next = list[Math.max(0, Math.min(list.length - 1, i + (e.key === "j" ? 1 : -1)))];
      if (next && next.id !== person?.id) open(next.id);
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const menu: MenuItem[] = [
    can && { icon: FileUp, label: "Bring people in", onSelect: () => (setPicks(null), setSheet("import")) },
    data.contacts.length > 0 && { icon: CheckSquare, label: "Choose several", onSelect: () => setPicked(new Set()) },
    can && { icon: Users, label: "New group", onSelect: () => void newGroup() },
    data.contacts.length > 1 && { icon: Copy, label: "Look for people here twice", onSelect: () => setSheet("twice") },
    can && data.contacts.length > 3 && { icon: WandSparkles, label: "Tidy up with Ask", onSelect: () => ask("Look through my contacts and tell me what could be tidied: names that are written oddly, missing countries on numbers, people who look the same. Ask before you change anything.") },
    data.contacts.length > 0 && { icon: Download, label: "Save a copy", onSelect: () => setSheet("export") },
    { icon: Bell, label: "Reminders and names", onSelect: () => setSheet("settings") },
    ...(shell?.menu.length ? [{ type: "divider" } as MenuItem, ...shell.menu] : []),
  ];
  const top = (
    <TopNav
      title={doc.title}
      className={both ? undefined : "border-transparent"}
      actions={
        <div className="flex items-center gap-0.5">
          {shell && <IconButton label="Ask about your people" icon={Sparkles} active={shell.asking} onClick={shell.toggleAsk} />}
          {can && <IconButton label="New person" icon={Plus} onClick={() => add()} data-testid="contacts-new" />}
          <MenuButton label="More" items={menu} />
        </div>
      }
    />
  );
  const over = !both && !!shown;
  const target = tabs.find((t) => t.id === adding);

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col">
      {both && top}
      <div className="ct" data-split={both || undefined}>
        <section className="ct-listpane" data-away={over || undefined} aria-label="Everyone">
          {!both && top}
          <List
            book={book}
            list={list}
            searching={searching}
            query={query}
            onQuery={setQuery}
            searchRef={searchRef}
            scrollRef={listRef}
            soon={soon}
            twin={twin}
            joining={joining}
            onJoin={() => twin && void join(twin)}
            onTwin={() => void lookAtTwin()}
            tabs={tabs}
            tab={here.id}
            onTab={setTab}
            groupMenu={groupMenu}
            onMessageAll={() => setSheet("chat")}
            onPlan={plan}
            shown={both ? (person?.id ?? null) : null}
            fresh={fresh}
            picked={live}
            onOpen={open}
            onPick={pick}
            onNew={(line) => add(line)}
            onImport={() => (setPicks(null), setSheet("import"))}
          />
          {live &&
            (target ? (
              <div className="ct-choose" role="toolbar" aria-label={`Add people to ${target.label}`}>
                <Button onClick={stopPicking}>Cancel</Button>
                <Button variant="primary" disabled={!live.size} onClick={() => void putIn()}>
                  {live.size ? `Add ${live.size.toLocaleString()} to ${target.label}` : `Choose people for ${target.label}`}
                </Button>
              </div>
            ) : (
              <SelectionBar book={book} title={doc.title} picked={live} allIds={list.map((c) => c.id)} onPick={setPicked} onDone={stopPicking} />
            ))}
        </section>
        <section ref={pane} className="ct-pane" data-away={(!both && !shown) || undefined} aria-label={person ? displayName(person) : "Person"}>
          {person && (both || shown) ? (
            <PersonView
              key={at}
              book={book}
              c={person}
              pref={{ kind: "c", fileId: item.fileId, contactId: person.id }}
              country={country}
              onBack={both ? undefined : back}
              face={face}
              ask={ask}
              onOpen={open}
              onEdit={() => setForm({ id: person.id })}
              onDeleted={() => {
                lastShown.delete(item.fileId);
                pushed.current = false;
                open(null);
              }}
            />
          ) : (
            shown && (
              <div className="grid min-h-full place-items-center p-6">
                <EmptyState icon={<Users className="h-5 w-5" />} title="They aren’t in your contacts any more" action={<Button onClick={() => (both ? open(null) : back())}>Back to everyone</Button>} />
              </div>
            )
          )}
        </section>
      </div>

      <NewPerson
        book={book}
        open={sheet === "new"}
        onClose={() => setSheet(null)}
        country={country}
        start={start.line}
        known={start.known}
        onAdded={added}
        onImport={(people) => {
          setPicks(people ?? null);
          setSheet("import");
        }}
        onForm={(initial) => {
          setSheet(null);
          setForm({ id: null, initial });
        }}
        onCard={() => {
          setSheet(null);
          ask("Add the person on this business card to my contacts.", { send: false });
        }}
      />
      <ContactForm book={book} open={!!form} contactId={form?.id} initial={form?.initial} onClose={() => setForm(null)} onSaved={(id) => !form?.id && added(id, true)} />
      <ImportSheet item={item} open={sheet === "import"} start={picks} onClose={() => setSheet(null)} onDuplicates={() => setSheet("twice")} />
      <ExportSheet item={item} open={sheet === "export"} onClose={() => setSheet(null)} title={doc.title} />
      <DuplicatesSheet item={item} open={sheet === "twice"} onClose={() => setSheet(null)} />
      <SettingsSheet item={item} open={sheet === "settings"} onClose={() => setSheet(null)} />
      <GroupChat title={here.label} people={group} users={facts.users} open={sheet === "chat"} onClose={() => setSheet(null)} />
    </div>
  );
}
