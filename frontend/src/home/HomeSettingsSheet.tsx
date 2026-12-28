import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Cable, ChevronLeft, ChevronRight, KeyRound, LayoutGrid, Pencil, Plus, Users, Workflow, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { homeApi, type Home } from "@/api/home";
import { Sheet } from "@/components/shared/Sheet";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { AutomationsPanel } from "./automations/AutomationsPanel";
import { useAutomations } from "./automations/useAutomations";
import { ConnectionPanel } from "./ConnectionPanel";
import { PeopleSection } from "./PeopleSection";
import { PinPanel } from "./PinPanel";
import { RoomsPanel } from "./RoomsPanel";
import { reachOf } from "./state";

/**
 * Looking after a home: a short list, each a tap into its own view. Its
 * name, the order of its rooms, people (only Promptly users who are members
 * see or control it; there are no guests), automations, the PIN, and its
 * Home Assistant. The owner and co-owners run it; a member uses it and can
 * leave (``PeopleSection``).
 */

export type SettingsView = "menu" | "name" | "rooms" | "people" | "automations" | "pin" | "connection";
const TITLES: Record<SettingsView, string> = { menu: "Home settings", name: "Name", rooms: "Rooms", people: "People", automations: "Automations", pin: "PIN", connection: "Home Assistant" };

export function HomeSettingsSheet({
  view,
  home,
  onView,
  onAddDevice,
  onLeft,
}: {
  /** ``null``: closed. */
  view: SettingsView | null;
  home: Home;
  onView: (v: SettingsView | null) => void;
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
        {at === "pin" && <PinPanel home={home} />}
        {at === "connection" && <ConnectionPanel home={home} onGone={() => onView(null)} />}
      </div>
    </Sheet>
  );
}

function Menu({ home, go, onAddDevice }: { home: Home; go: (v: SettingsView) => void; onAddDevice: () => void }) {
  const autos = useAutomations(home);
  const manage = home.can_manage;
  const box = home.boxes[0];
  const reach = reachOf(home);
  const names = home.members.map((m) => m.name || m.username);
  const says: Partial<Record<SettingsView, string>> = {
    rooms: home.areas.length === 0 ? "None yet" : `${home.areas.length} ${home.areas.length === 1 ? "room" : "rooms"}, in your order`,
    people: names.length <= 3 ? names.join(", ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`,
    automations: autos.list.length === 0 ? "None yet" : `${autos.list.length}, ${autos.list.filter((a) => a.enabled && a.steps > 0).length} switched on`,
    pin: home.pin ? "Asked for before unlocking or opening" : "Off. Unlocking takes a held button",
    connection: reach === "well" ? "Connected" : reach === "starting" ? "Connecting" : "Can't be reached",
  };
  const row = (v: SettingsView, Icon: LucideIcon, title: string) => <Item key={v} icon={<Icon width={18} height={18} aria-hidden />} title={title} says={says[v]} onPick={() => go(v)} />;
  return (
    <>
      <p className="hm-muted -mt-2">{manage ? "You look after this home" : "You use this home. Its owner and co-owners look after it."}</p>
      <div className="hm-list">
        {manage && box && <Item icon={<Plus width={18} height={18} aria-hidden />} title="Add a device" says="In Home Assistant" onPick={onAddDevice} />}
        {((manage && box) || autos.list.length > 0) && row("automations", Workflow, "Automations")}
        {manage && box && row("rooms", LayoutGrid, "Rooms")}
        {row("people", Users, "People")}
        {manage && row("pin", KeyRound, "PIN")}
        {box && row("connection", Cable, "Home Assistant")}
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

