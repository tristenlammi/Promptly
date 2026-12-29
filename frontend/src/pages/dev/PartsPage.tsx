import { Bell, CalendarDays, CalendarPlus, Camera, Car, Copy, ListChecks, Mic, Moon, Pencil, Plus, Search, Share2, ShoppingCart, StickyNote, Sun, Trash2, Users } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { ActionCard, type ActionState } from "@/components/shared/ActionCard";
import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { Card } from "@/components/shared/Card";
import { CheckCircle, CheckRow } from "@/components/shared/CheckRow";
import { Chip } from "@/components/shared/Chip";
import { Composer } from "@/components/shared/Composer";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Count } from "@/components/shared/Count";
import { Dialog } from "@/components/shared/Dialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { Field, SearchField, Select, TextArea, TextInput } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { ListDetail } from "@/components/shared/ListDetail";
import { List, ListRow } from "@/components/shared/ListRow";
import { Mark } from "@/components/shared/Mark";
import { MenuButton } from "@/components/shared/Menu";
import { PageHeader } from "@/components/shared/PageHeader";
import { People } from "@/components/shared/People";
import { ProgressBar, ProgressRing } from "@/components/shared/Progress";
import { promptText } from "@/components/shared/PromptDialog";
import { Section } from "@/components/shared/Section";
import { Segmented } from "@/components/shared/Segmented";
import { ShareDialog, type SharedWith } from "@/components/shared/ShareDialog";
import { SkeletonAvatarRows, SkeletonCardGrid, SkeletonText } from "@/components/shared/Skeleton";
import { Tile } from "@/components/shared/Tile";
import { Toggle, ToggleRow } from "@/components/shared/Toggle";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { toast } from "@/store/toastStore";

/*
 * /dev/parts: every shared part in every state, to look at and to try with a
 * keyboard. See flags.ts for how to reach it. The names on it are made up.
 */

const PEOPLE: SharedWith[] = [
  { id: "a1", name: "Ada", owner: true, you: true, role: "edit" },
  { id: "b2", name: "Ben", role: "edit" },
  { id: "c3", name: "Cleo Hart", role: "view" },
  { id: "d4", name: "Dan", role: "view" },
  { id: "e5", name: "Edie", role: "view" },
];
const ROLES = [
  { value: "edit", label: "Can edit" },
  { value: "view", label: "Can look" },
];

/** One part: its name, and what it looks like. */
function Part({ name, children, wide }: { name: string; children: ReactNode; wide?: boolean }) {
  return (
    <section id={name} data-part={name} className={wide ? "flex min-w-0 flex-col gap-3 lg:col-span-2" : "flex min-w-0 flex-col gap-3"}>
      <h2 className="ui-small font-medium">{name}</h2>
      {children}
    </section>
  );
}
const Line = ({ children }: { children: ReactNode }) => <div className="flex flex-wrap items-center gap-2">{children}</div>;

export default function PartsPage() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const first = useRef(dark);
  // Only this page: the theme that was chosen stays chosen.
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  useEffect(() => {
    const was = first.current;
    return () => {
      document.documentElement.classList.toggle("dark", was);
    };
  }, []);

  const [view, setView] = useState("week");
  const [part, setPart] = useState("today");
  const [on, setOn] = useState(true);
  const [ticks, setTicks] = useState([false, true, false]);
  const tick = (i: number) => (d: boolean) => setTicks((t) => t.map((x, n) => (n === i ? d : x)));
  const [ask, setAsk] = useState<ActionState>("ask");
  const [text, setText] = useState("");
  const [words, setWords] = useState("What have I got on tomorrow, and when should I leave for the dentist?");
  const [q, setQ] = useState("");
  const [chip, setChip] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const [people, setPeople] = useState(PEOPLE);
  const [who, setWho] = useState<number | null>(null);
  const close = () => setOpen(null);

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden bg-[var(--sheet)] pb-28 text-[var(--text)]">
      <PageHeader
        title="Parts"
        aside="for developers"
        sections={[
          { value: "today", label: "Today" },
          { value: "all", label: "All", count: 3 },
          { value: "old", label: "Older" },
        ]}
        section={part}
        onSection={setPart}
        people={<People people={PEOPLE} />}
        end={<IconButton label={dark ? "Light" : "Dark"} icon={dark ? Sun : Moon} onClick={() => setDark(!dark)} />}
        more={[{ label: "Rename", icon: Pencil, onSelect: () => undefined }, { type: "divider" }, { label: "Delete", icon: Trash2, danger: true, onSelect: () => undefined }]}
        action={{ label: "New thing", onClick: () => setOpen("form") }}
      />
      <main className="mx-auto grid max-w-6xl grid-cols-1 gap-x-10 gap-y-9 px-4 pt-4 md:px-6 lg:grid-cols-2">
        <Part name="Button">
          <Line>
            <Button variant="primary" leftIcon={<Plus className="h-4 w-4" />}>
              New event
            </Button>
            <Button>Later</Button>
            <Button variant="ghost">Cancel</Button>
            <Button variant="danger">Delete</Button>
          </Line>
          <Line>
            <Button variant="primary" loading>
              Saving
            </Button>
            <Button loading>Loading</Button>
            <Button variant="primary" disabled>
              Not yet
            </Button>
            <Button disabled>Not yet</Button>
          </Line>
          <Line>
            <Button size="sm" variant="primary">
              Small
            </Button>
            <Button size="sm">Small</Button>
            <Button size="lg" variant="primary">
              Large
            </Button>
            <Button size="lg">Large</Button>
          </Line>
          <Button block>As wide as it can</Button>
        </Part>

        <Part name="IconButton, Count, Mark, People">
          <Line>
            <IconButton label="Search" icon={Search} shortcut="Ctrl K" />
            <IconButton label="Search is open" icon={Search} active />
            <IconButton label="News" icon={Bell} count={3} />
            <IconButton label="Messages" icon={Bell} count />
            <IconButton label="Delete" icon={Trash2} danger />
            <IconButton label="Not now" icon={Copy} disabled />
          </Line>
          <Line>
            <Count n={2} />
            <Count n={140} />
            <Count n={12} quiet />
            <Count n />
            <span className="w-2" />
            <Mark icon={CalendarDays} colour="var(--tile-1)" size={22} />
            <Mark icon={ListChecks} colour="var(--tile-2)" />
            <Mark icon={StickyNote} colour="var(--tile-3)" size={36} />
            <Mark name="Shop site" />
            <Mark name="Garden" />
          </Line>
          <Line>
            <People people={PEOPLE} />
            <People people={PEOPLE.slice(0, 2)} size={24} />
          </Line>
        </Part>

        <Part name="Segmented">
          <Segmented label="View" value={view} onChange={setView} options={["Day", "Week", "Month"].map((l) => ({ value: l.toLowerCase(), label: l }))} />
          <Segmented label="Small" size="sm" value={view} onChange={setView} options={["Day", "Week", "Month"].map((l) => ({ value: l.toLowerCase(), label: l, disabled: l === "Month" }))} />
          <Segmented label="Full width" className="w-full" value={view} onChange={setView} options={["Day", "Week", "Month"].map((l) => ({ value: l.toLowerCase(), label: l }))} />
        </Part>

        <Part name="Toggle, Chip">
          <Line>
            <Toggle label="On" checked={on} onChange={setOn} />
            <Toggle label="The other way" checked={!on} onChange={(v) => setOn(!v)} />
            <Toggle label="Can't, on" checked disabled onChange={() => undefined} />
            <Toggle label="Can't, off" checked={false} disabled onChange={() => undefined} />
          </Line>
          <List>
            <ToggleRow title="Birthdays" detail="Say it on the morning itself" checked={on} onChange={setOn} />
            <ToggleRow title="Weather" checked={!on} onChange={(v) => setOn(!v)} />
          </List>
          <Line>
            <Chip active={chip} onClick={() => setChip(!chip)}>
              Unread
            </Chip>
            <Chip active={!chip} onClick={() => setChip(!chip)}>
              Mine
            </Chip>
            <Chip>Only a label</Chip>
          </Line>
        </Part>

        <Part name="ListRow">
          <List label="Spent">
            <ListRow leading={<Mark icon={Car} colour="var(--tile-4)" />} title="BP Newstead" subtitle="Getting around" trailing="$71.30" onClick={() => undefined} />
            <ListRow leading={<Mark icon={ShoppingCart} colour="var(--tile-2)" />} title="A shop with a name that is much longer than the line it has to be on" subtitle="Groceries, and a second line that is too long as well for one line" trailing="$64.80" onClick={() => undefined} />
            <ListRow title="Only a title" />
          </List>
          <div>
            <ListRow leading={<UserAvatar name="Ben" userId="b2" size={36} />} title="Ben" subtitle="See you at six" trailing="17:20" unread onClick={() => undefined} />
            <ListRow leading={<UserAvatar name="Cleo" userId="c3" size={36} />} title="Cleo" subtitle="The one that is open" trailing="Mon" selected onClick={() => undefined} />
            <ListRow leading={<UserAvatar name="Family" userId="d4" size={36} />} title="Family" subtitle="Ada: who has the keys?" trailing="Sun" unread={4} onClick={() => undefined} action={<IconButton label="Search in it" icon={Search} />} />
          </div>
        </Part>

        <Part name="CheckRow">
          <List label="Tasks">
            <CheckRow done={ticks[0]} onChange={tick(0)} title="Ring the dentist" detail="Today, 9:00" />
            <CheckRow done={ticks[1]} onChange={tick(1)} title="Water the plants" />
            <CheckRow
              done={ticks[2]}
              onChange={tick(2)}
              title="A task with a long name that needs more than one line to say what it is about, and the words open it"
              detail="Home"
              trailing="Fri"
              onOpen={() => toast.info("Opened")}
              action={<IconButton label="More" icon={Pencil} />}
            />
            <CheckRow done disabled onChange={() => undefined} title="Can't be changed" />
          </List>
          <Line>
            <CheckCircle label="Just the circle" done={ticks[0]} onChange={tick(0)} />
            <CheckCircle label="In green" done={ticks[1]} onChange={tick(1)} colour="var(--success-fill)" />
          </Line>
        </Part>

        <Part name="Card, Section">
          <Section title="A heading" hint="And a line under it" action={<Button size="sm">See all</Button>}>
            <Card>Plain words in a card.</Card>
            <Card onClick={() => toast.info("The card")} label="A card to press">
              <div className="flex items-center justify-between gap-2">
                A card that does one thing <IconButton label="A button in it" icon={Pencil} onClick={(e) => e.stopPropagation()} />
              </div>
            </Card>
          </Section>
        </Part>

        <Part name="ActionCard">
          <ActionCard
            state={ask}
            icon={<CalendarPlus />}
            title={ask === "done" ? "In your calendar" : ask === "working" ? "Putting it in" : "Booking opens Friday, 9:00"}
            detail={ask === "ask" ? "Put it in the calendar?" : undefined}
            actions={
              ask === "done"
                ? [{ label: "Undo", onClick: () => setAsk("ask") }]
                : [
                    { label: "No", onClick: () => undefined },
                    {
                      label: "Yes",
                      main: true,
                      onClick: () => {
                        setAsk("working");
                        window.setTimeout(() => setAsk("done"), 1200);
                      },
                    },
                  ]
            }
          />
          <ActionCard state="working" title="Looking through your mail" />
          <ActionCard state="done" title="Sent to Ben" actions={[{ label: "Open", onClick: () => undefined }]} />
          <ActionCard state="failed" title="Couldn't reach your calendar" detail="Nothing was changed." actions={[{ label: "Try again", onClick: () => undefined }]} />
        </Part>

        <Part name="Tile" wide>
          <div className="grid auto-rows-[170px] grid-flow-dense grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
            <Tile title="Tasks" mark={<Mark icon={ListChecks} colour="var(--tile-2)" size={22} />} aside={2} tall onOpen={() => toast.info("Tasks")}>
              <div className="-ml-2.5">
                <CheckRow done={ticks[0]} onChange={tick(0)} title="Ring the dentist" />
                <CheckRow done={ticks[1]} onChange={tick(1)} title="Water the plants" />
              </div>
            </Tile>
            <Tile title="Calendar" mark={<Mark icon={CalendarDays} colour="var(--tile-1)" size={22} />} aside="Today" wide onOpen={() => toast.info("Calendar")} foot="Then nothing until Friday">
              <div className="ui-row-title">Dentist, 15:30</div>
              <div className="ui-row-second">Leave at 15:05</div>
            </Tile>
            <Tile title="Budget" onOpen={() => toast.info("Budget")}>
              <div className="text-2xl font-semibold tabular-nums">$412</div>
              <div className="ui-row-second">until Thursday</div>
            </Tile>
            <Tile title="Beach, last June" picture="/pwa-photos-512.png" onOpen={() => toast.info("Photos")} />
            <Tile title="A mail from the school" wide actions={<Button size="sm">Answer</Button>} foot="An hour ago">
              <div className="ui-row-second">Swimming is moved to Monday.</div>
            </Tile>
          </div>
        </Part>

        <Part name="Field">
          <Field label="Name" hint="As it is on the card">
            <TextInput defaultValue="Ada" />
          </Field>
          <Field label="Amount" error="That isn't a number">
            <TextInput defaultValue="12,x" aria-invalid />
          </Field>
          <Field label="Who">
            <Select defaultValue="view">
              {ROLES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </Select>
          </Field>
          <TextArea aria-label="More" placeholder="Anything else" />
          <SearchField value={q} onChange={setQ} label="Search people" />
          <TextInput aria-label="Can't be changed" disabled defaultValue="Can't be changed" />
        </Part>

        <Part name="Composer">
          <Composer label="Ask" placeholder="Ask about this page" value={text} onChange={setText} onSend={() => setText("")} before={<IconButton label="Add a photo" icon={Camera} />} after={<IconButton label="Speak" icon={Mic} />} />
          <Composer label="With words in it" value={words} onChange={setWords} onSend={() => setWords("")} before={<IconButton label="Add" icon={Plus} />} />
          <Composer label="Answering" value="" onChange={() => undefined} onSend={() => undefined} busy onStop={() => undefined} />
          <Composer label="Can't" placeholder="You can only read here" value="" onChange={() => undefined} onSend={() => undefined} disabled />
        </Part>

        <Part name="Dialog, Menu, Toast">
          <Line>
            <Button onClick={() => setOpen("form")}>A form</Button>
            <Button onClick={() => setOpen("long")}>A long one</Button>
            <Button onClick={() => setOpen("share")} leftIcon={<Share2 className="h-4 w-4" />}>
              Share
            </Button>
            <Button onClick={() => void confirm({ title: "Delete this list?", message: "Its 12 things go with it.", confirmLabel: "Delete", danger: true })}>Ask first</Button>
            <Button onClick={() => void promptText({ title: "Rename", initialValue: "holiday.jpg", selectStem: true })}>One line</Button>
          </Line>
          <Line>
            <MenuButton
              label="A menu"
              items={[
                { type: "label", label: "Sort by" },
                { label: "Name", checked: true, onSelect: () => undefined },
                { label: "Newest", checked: false, onSelect: () => undefined },
                { type: "divider" },
                { label: "Copy", icon: Copy, hint: "Ctrl C", onSelect: () => undefined },
                { label: "Not now", icon: Pencil, disabled: true, onSelect: () => undefined },
                { label: "Delete", icon: Trash2, danger: true, onSelect: () => undefined },
              ]}
            />
            <Button onClick={() => undo()}>Toast with Undo</Button>
            <Button onClick={() => toast.success("Saved")}>Good</Button>
            <Button onClick={() => toast.error("Couldn't save that. Is the server there?")}>Bad</Button>
          </Line>
        </Part>

        <Part name="Progress, Callout">
          <Line>
            <ProgressRing value={0.6}>3/5</ProgressRing>
            <ProgressRing value={0.5} parts={4} label="Two of four" />
            <ProgressRing value={0} size={36} stroke={4} />
          </Line>
          <ProgressBar value={0.7} label="Read" />
          <Callout tone="info">Something to know.</Callout>
          <Callout tone="warning">Something to look at.</Callout>
          <Callout tone="danger">Something that went wrong.</Callout>
        </Part>

        <Part name="EmptyState">
          <EmptyState icon={<Users className="h-5 w-5" />} title="Nobody here yet" description="People you add show up here, with how to reach them." action={<Button variant="primary">Add somebody</Button>} secondaryAction={<Button variant="ghost">Bring them in</Button>} />
          <EmptyState compact title="Nothing by that name" />
        </Part>

        <Part name="Skeleton">
          <SkeletonAvatarRows count={3} />
          <SkeletonText count={3} />
          <SkeletonCardGrid count={2} />
        </Part>

        <Part name="ListDetail" wide>
          <div className="h-[360px] overflow-hidden rounded-[var(--r-card)] border border-[var(--border)]">
            <ListDetail
              label="People"
              open={who !== null}
              onBack={() => setWho(null)}
              list={
                <div className="p-2">
                  {PEOPLE.map((p, i) => (
                    <ListRow key={p.id} leading={<UserAvatar name={p.name} userId={p.id} size={32} />} title={p.name} selected={who === i} onClick={() => setWho(i)} />
                  ))}
                </div>
              }
              detail={
                who !== null && (
                  <>
                    <PageHeader title={PEOPLE[who].name} more={[{ label: "Copy", onSelect: () => undefined }]} />
                    <p className="px-5">Everything about {PEOPLE[who].name}.</p>
                  </>
                )
              }
              empty={<EmptyState title="Choose somebody" />}
            />
          </div>
        </Part>
      </main>

      <Dialog
        open={open === "form"}
        onClose={close}
        title="New event"
        footer={
          <>
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button variant="primary" onClick={close}>
              Save
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label="What">
            <TextInput placeholder="Dentist" />
          </Field>
          <Field label="Where">
            <TextInput />
          </Field>
          <ToggleRow title="All day" checked={on} onChange={setOn} className="!px-0" />
        </div>
      </Dialog>
      <Dialog open={open === "long"} onClose={close} title="A long one" description="It scrolls inside, and its name stays.">
        {Array.from({ length: 30 }, (_, i) => (
          <p key={i} className="py-1.5">
            Line {i + 1}, with some words after it.
          </p>
        ))}
      </Dialog>
      <ShareDialog
        open={open === "share"}
        onClose={close}
        what="Holiday list"
        note="They see it at once, and can stop whenever they like."
        people={people}
        roles={ROLES}
        onRole={(id, role) => setPeople((l) => l.map((p) => (p.id === id ? { ...p, role } : p)))}
        onRemove={(id) => setPeople((l) => l.filter((p) => p.id !== id))}
        add={<SearchField value={q} onChange={setQ} label="Add somebody" />}
        onShare={q ? close : undefined}
      />
    </div>
  );
}

function undo() {
  toast.info("Task ticked off", { action: { label: "Undo", onClick: () => undefined } });
}
