import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, House, KeyRound, LayoutGrid, Music, Pencil, Plus, Users, Workflow, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { homeApi, type Home, type HomeBox } from "@/api/home";
import { Sheet } from "@/components/shared/Sheet";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { AutomationsPanel } from "./automations/AutomationsPanel";
import { useAutomations } from "./automations/useAutomations";
import { MusicSection } from "./MusicSection";
import { PeopleSection } from "./PeopleSection";
import { PinPanel } from "./PinPanel";
import { RoomsPanel } from "./RoomsPanel";

/**
 * Looking after a home: a short list, each a tap into its own view. Its
 * name, rooms, people (only Promptly users who are members see or control
 * it; there are no guests), automations, music, the PIN, and its box with
 * the brands that have been added. The owner and co-owners run it; a member
 * uses it and can leave (``PeopleSection``).
 */

export type SettingsView = "menu" | "name" | "rooms" | "people" | "automations" | "music" | "pin" | "box";
const TITLES: Record<SettingsView, string> = { menu: "Home settings", name: "Name", rooms: "Rooms", people: "People", automations: "Automations", music: "Music", pin: "PIN", box: "Home box" };

const btn =
  "inline-flex h-10 items-center justify-center rounded-xl border border-[var(--border)] px-3 text-sm font-medium text-[var(--text)] transition hover:bg-[var(--hover)] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]";
function ago(iso: string | null): string {
  if (!iso) return "never";
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 2) return "just now";
  if (mins < 60) return `${mins} minutes ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)} hours ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function HomeSettingsSheet({
  view,
  home,
  onView,
  onAddBox,
  onAddDevice,
  onLeft,
}: {
  /** ``null``: closed. */
  view: SettingsView | null;
  home: Home;
  onView: (v: SettingsView | null) => void;
  onAddBox: () => void;
  onAddDevice: () => void;
  onLeft: () => void;
}) {
  // What it was opened on: Back only goes to a list that was there.
  const [from, setFrom] = useState<SettingsView>("menu");
  const [auto, setAuto] = useState<{ id: string; name: string } | null>(null);
  const open = view !== null;
  useEffect(() => {
    if (open) {
      setFrom(view);
      setAuto(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const at = view ?? "menu";
  const back = auto ? () => setAuto(null) : at !== from && from === "menu" ? () => onView("menu") : null;
  return (
    <Sheet
      open={open}
      onClose={() => onView(null)}
      size="md"
      title={
        <span className="hm flex items-center gap-1">
          {back && <button type="button" className="hm-rb plain -my-2 -ml-3" aria-label="Back" onClick={back}><ChevronLeft className="h-5 w-5" aria-hidden /></button>}
          <span className="truncate">{at === "menu" ? home.name : auto ? auto.name : TITLES[at]}</span>
        </span>
      }
    >
      <div className="hm hm-stack pb-2">
        {at === "menu" && <Menu home={home} go={onView} onAddDevice={onAddDevice} />}
        {at === "name" && <NamePanel home={home} onDone={() => onView("menu")} />}
        {at === "rooms" && <RoomsPanel home={home} />}
        {at === "people" && <PeopleSection open home={home} onLeft={onLeft} />}
        {at === "automations" && <AutomationsPanel home={home} one={auto?.id ?? null} onOne={setAuto} />}
        {at === "music" && <section aria-label="Music">{home.boxes.map((b) => <MusicSection key={b.id} home={home} box={b} owner={home.can_manage} />)}</section>}
        {at === "pin" && <PinPanel home={home} />}
        {at === "box" && <BoxPanel home={home} onAddBox={onAddBox} />}
      </div>
    </Sheet>
  );
}

function Menu({ home, go, onAddDevice }: { home: Home; go: (v: SettingsView) => void; onAddDevice: () => void }) {
  const autos = useAutomations(home);
  const manage = home.can_manage;
  const online = home.boxes.filter((b) => b.online).length;
  const names = home.members.map((m) => m.name || m.username);
  const says: Partial<Record<SettingsView, string>> = {
    rooms: home.areas.length === 0 ? "None yet" : `${home.areas.length} ${home.areas.length === 1 ? "room" : "rooms"}, in your order`,
    people: names.length <= 3 ? names.join(", ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`,
    automations: autos.list.length === 0 ? "None yet" : `${autos.list.length}, ${autos.list.filter((a) => a.enabled && a.steps > 0).length} switched on`,
    pin: home.pin ? "Asked for before unlocking or opening" : "Off. Unlocking takes a held button",
    box: home.boxes.length === 0 ? "None" : online === home.boxes.length ? (home.boxes.every((b) => b.ready) ? "Connected" : "Starting up") : online === 0 ? "Can't be reached" : `${home.boxes.length - online} offline`,
  };
  const row = (v: SettingsView, Icon: LucideIcon, title: string) => <Item key={v} icon={<Icon width={18} height={18} aria-hidden />} title={title} says={says[v]} onPick={() => go(v)} />;
  return (
    <>
      <p className="hm-muted -mt-2">{manage ? "You look after this home" : "You use this home. Its owner and co-owners look after it."}</p>
      <div className="hm-list">
        {manage && home.boxes.some((b) => b.ready) && <Item icon={<Plus width={18} height={18} aria-hidden />} title="Add a device" says="A light, a plug, a bridge, a speaker" onPick={onAddDevice} />}
        {home.boxes.length > 0 && (manage || autos.list.length > 0) && row("automations", Workflow, "Automations")}
        {manage && row("rooms", LayoutGrid, "Rooms")}
        {row("people", Users, "People")}
        {home.boxes.length > 0 && row("music", Music, "Music")}
        {manage && row("pin", KeyRound, "PIN")}
        {row("box", House, "Home box")}
        {manage && <Item icon={<Pencil width={18} height={18} aria-hidden />} title="Name" says={home.name} onPick={() => go("name")} />}
      </div>
    </>
  );
}

function Item({ icon, title, says, onPick }: { icon: ReactNode; title: string; says?: string; onPick: () => void }) {
  return (
    <button type="button" className="hm-li" onClick={onPick}>
      <span className="hm-ic">{icon}</span>
      <span className="hm-grow"><span className="nm">{title}</span>{says && <span className="st">{says}</span>}</span>
      <ChevronRight className="h-[18px] w-[18px] shrink-0 text-[var(--text-muted)]" aria-hidden />
    </button>
  );
}

const oops = (fallback: string) => (e: unknown) => toast.error(apiErrorMessage(e, fallback));

function NamePanel({ home, onDone }: { home: Home; onDone: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(home.name);
  const rename = useMutation({
    mutationFn: () => homeApi.rename(home.id, name.trim()),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["home", "homes"] });
      onDone();
    },
    onError: oops("Couldn't rename it."),
  });
  const ok = name.trim() !== "" && name.trim() !== home.name;
  return (
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (ok) rename.mutate(); }}>
      <input className="hm-field !w-auto min-w-0 flex-1" value={name} maxLength={80} aria-label="Home's name" onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="hm-btn go !min-h-12 !rounded-2xl" disabled={rename.isPending || !ok}>Save</button>
    </form>
  );
}

function BoxPanel({ home, onAddBox }: { home: Home; onAddBox: () => void }) {
  const qc = useQueryClient();
  const [code, setCode] = useState<string | null>(null);
  const release = useMutation({ mutationFn: (boxId: string) => homeApi.releaseBox(home.id, boxId), onSuccess: (c) => { setCode(c); void qc.invalidateQueries({ queryKey: ["home", "homes"] }); }, onError: oops("Couldn't release it.") });
  return (
    <section aria-label="Home box">
      {home.boxes.length === 0 && <p className="hm-muted">This home has no box.</p>}
      <ul className="flex flex-col gap-3">
        {home.boxes.map((b) => <BoxRow key={b.id} home={home} box={b} owner={home.can_manage} busy={release.isPending} onRelease={() => release.mutate(b.id)} />)}
      </ul>
      {code && (
        <div role="status" className="hm-ask mt-3">
          <p><b className="font-semibold">The box is out of this home.</b> Whoever has it next adds it with this code. It's shown this once:</p>
          <code className="block select-all rounded-xl bg-[var(--hover)] px-3 py-2 text-center font-mono text-lg tracking-widest">{code}</code>
        </div>
      )}
      {home.can_manage && <button type="button" className="hm-link mt-3 !ml-0 !px-0 text-[13px]" onClick={onAddBox}>Add a separate box with its code</button>}
    </section>
  );
}

function BoxRow({ home, box, owner, busy, onRelease }: { home: Home; box: HomeBox; owner: boolean; busy: boolean; onRelease: () => void }) {
  const qc = useQueryClient();
  const connected = useQuery({ queryKey: ["home", "connected", home.id, box.id], queryFn: () => homeApi.connected(home.id, box.id), enabled: box.online && owner });
  const drop = useMutation({
    mutationFn: (id: string) => homeApi.disconnect(home.id, box.id, id),
    onSuccess: () => {
      void connected.refetch();
      void qc.invalidateQueries({ queryKey: ["home", "homes"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't remove that.")),
  });
  return (
    <li className="rounded-xl border border-[var(--border)] p-3">
      <div className="flex items-center gap-3">
        <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", box.online ? "bg-[var(--success)]" : "bg-[var(--border)]")} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-[var(--text)]">{box.name}</span>
          <span className="block text-xs text-[var(--text-muted)]">
            {box.builtin ? "Part of this Promptly, " : ""}
            {box.online ? (box.ready ? "Online" : "Starting up") : box.builtin && !box.last_seen_at ? "Starting up" : `Offline, last seen ${ago(box.last_seen_at)}`}
            {box.version ? `, version ${box.version}` : ""}
          </span>
        </span>
        {owner && !box.builtin && (
          <button type="button" className={btn} disabled={busy} onClick={() => { if (window.confirm("Take this box out of your home? It forgets the brands, devices, music and rooms you set up on it, and you'll get a code for whoever has it next.")) onRelease(); }}>
            Move or give away
          </button>
        )}
      </div>
      {box.online && owner && (
        <div className="mt-3 border-t border-[var(--border)] pt-3">
          <p className="mb-1 text-xs font-medium text-[var(--text-muted)]">Brands and bridges added</p>
          {connected.isLoading && <p className="text-sm text-[var(--text-muted)]">Looking…</p>}
          {connected.data && connected.data.length === 0 && <p className="text-sm text-[var(--text-muted)]">None yet. Use "Add a device" on your Home page.</p>}
          <ul className="flex flex-col divide-y divide-[var(--border)]">
            {connected.data?.map((c) => (
              <li key={c.id} className="flex min-h-11 items-center gap-3 py-1.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-[var(--text)]">{c.title || c.brand_name}</span>
                  <span className="block truncate text-xs text-[var(--text-muted)]">{c.brand_name}{c.state && c.state !== "loaded" ? ", not working right now" : ""}</span>
                </span>
                <button type="button" className={btn} disabled={drop.isPending} onClick={() => { if (window.confirm(`Remove ${c.title || c.brand_name}? The devices it brought go with it.`)) drop.mutate(c.id); }}>Remove</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}
