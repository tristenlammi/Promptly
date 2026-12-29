import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, House, Plus, Search, Settings, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useSearchParams } from "react-router-dom";

import { homeApi, type Home } from "@/api/home";
import { TopNav } from "@/components/layout/TopNav";
import { EmptyState } from "@/components/shared/EmptyState";
import { Skeleton } from "@/components/shared/Skeleton";
import { prefersReducedMotion } from "@/components/shared/usePresence";
import { cn } from "@/utils/cn";

import { DoProvider } from "./act";
import { Board } from "./board/Board";
import { ConnectForm } from "./ConnectForm";
import { DeviceSheet } from "./DeviceSheet";
import { FirstRun } from "./FirstRun";
import { Headline } from "./Headline";
import { HomeSettingsSheet, type SettingsView } from "./HomeSettingsSheet";
import { HomeSheets, type SheetName } from "./HomeSheets";
import "./home.css";
import { AddSheet, OpenHomeAssistant } from "./homeAssistant";
import { keyOf } from "./kinds";
import { homesQuery, HOMES_KEY, useLive } from "./live";
import { RoomPage } from "./RoomPage";
import { reachOf } from "./state";

/**
 * Home: how your home is, and everything in it a tap away.
 *
 * At the top, in words, whether anything needs a look, with what puts it
 * right. Then the page (``board/Board``): scenes, the devices used most, and
 * a card for each room lit by its own lamps; each person arranges their own.
 * A tap turns a thing on or off; dragging along a light dims it; holding it,
 * or its "…", opens the rest. A room's card opens the room (``RoomPage``,
 * ``?room=``). Unlocking or opening takes a held button, and the home's PIN
 * if it has one (``Careful``). People, the order of the rooms, automations,
 * the PIN and the connection are under Home settings.
 *
 * What's in the home comes from the family's own Home Assistant, connected
 * here with an address and a token (``ConnectForm``). Devices, rooms and
 * names are made there; Promptly only shows them and switches what's asked.
 *
 * Live: while the page is in front it asks the server every two seconds
 * whether anything changed (``live.ts``), and only what changed is drawn
 * again (``alike.ts``).
 */

export function HomePage() {
  const qc = useQueryClient();
  const { data: on, isLoading: checking } = useQuery({ queryKey: ["home", "available"], queryFn: homeApi.available, staleTime: 5 * 60_000 });
  const { data: homes, isLoading, isError, refetch } = useQuery({ ...homesQuery, enabled: on === true });
  const [picked, setPicked] = useState<string | null>(null);
  const home = useMemo(() => homes?.find((h) => h.id === picked) ?? homes?.[0] ?? null, [homes, picked]);
  useLive(home);

  const connected = async (homeId: string) => {
    await qc.invalidateQueries({ queryKey: HOMES_KEY });
    setPicked(homeId);
  };
  if (home) return <OneHome key={home.id} home={home} homes={homes ?? []} onPick={setPicked} onConnected={connected} stale={isError} onRetry={() => void refetch()} />;
  return (
    <>
      <TopNav title="Home" />
      <div className="hm min-h-0 flex-1 overflow-y-auto">
        <div className="hm-page">
          {checking || (on && isLoading) ? (
            <div className="hm-tiles" aria-hidden>{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-[118px] !rounded-[20px]" />)}</div>
          ) : on === false ? (
            <EmptyState icon={<House className="h-5 w-5" />} title="Promptly Home isn't turned on" description="Whoever looks after this Promptly can turn it on in Settings, This Promptly, Home." />
          ) : isError ? (
            <p role="alert" className="hm-muted">Couldn't load your home. <button type="button" className="hm-link" onClick={() => void refetch()}>Try again</button></p>
          ) : (
            <FirstRun lit={1} title="Connect your home" say="Your lights, speakers and doors, from the Home Assistant you already run. Promptly shows them and switches what you ask it to, and changes nothing else there.">
              <ConnectForm verb="Connect" onSend={(body) => homeApi.connect(body).then((r) => connected(r.home_id))} />
              <p className="hm-muted mt-6 text-[13.5px]">Is your home here already? Ask whoever connected it to add you: Home settings, then People.</p>
            </FirstRun>
          )}
        </div>
      </div>
    </>
  );
}

function IconButton({ icon: Icon, label, onClick, pressed, className }: { icon: LucideIcon; label: string; onClick: () => void; pressed?: boolean; className?: string }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={pressed} onClick={onClick} className={cn("hm-top", className)}>
      <Icon className="h-5 w-5" aria-hidden />
    </button>
  );
}

function OneHome({ home, homes, onPick, onConnected, stale, onRetry }: { home: Home; homes: Home[]; onPick: (id: string | null) => void; onConnected: (homeId: string) => Promise<void>; /** The last look at the homes failed. */ stale: boolean; onRetry: () => void }) {
  const [params, setParams] = useSearchParams();
  const asked = params.get("room");
  const room = asked && home.areas.some((a) => a.id === asked) ? asked : null;
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SheetName | null>(null);
  const [settings, setSettings] = useState<SettingsView | null>(() => ({ automations: "automations", settings: "menu" }[params.get("open") ?? ""] as SettingsView | undefined) ?? null);
  const [adding, setAdding] = useState(false);
  const [customise, setCustomise] = useState(0);
  const [editing, setEditing] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const homeAt = useRef(0);
  const opened = openKey ? home.entities.find((e) => keyOf(e) === openKey) ?? null : null;

  // ``?open=automations`` (back from the editor) opens the list once.
  useEffect(() => {
    if (params.has("open")) setParams((p) => { p.delete("open"); return p; }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** To a room, or (null) back to the page: the room's card and its page become one another. */
  const go = useCallback(
    (to: string | null) => {
      const now = new URLSearchParams(window.location.search).get("room");
      if (to === now) return;
      const change = () => setParams((p) => { if (to) p.set("room", to); else p.delete("room"); return p; }, { replace: now !== null && to !== null });
      if (now === null) homeAt.current = scroller.current?.scrollTop ?? 0;
      const card = (id: string | null) => (id ? scroller.current?.querySelector<HTMLElement>(`[data-room="${CSS.escape(id)}"]`) : null);
      const name = (el: HTMLElement | null | undefined, v: string) => el?.style.setProperty("view-transition-name", v);
      const from = card(to);
      const start = (document as Document & { startViewTransition?: (f: () => void) => { finished: Promise<void> } }).startViewTransition;
      if (!start || prefersReducedMotion() || (now !== null && to !== null)) return change();
      name(from, "hm-room");
      let back: HTMLElement | null | undefined;
      void start
        .call(document, () => {
          flushSync(change);
          back = card(now);
          name(back, "hm-room");
        })
        .finished.catch(() => undefined)
        .finally(() => name(back, "none"));
    },
    [setParams],
  );
  // A room opens at its top; the page is where it was left.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = room ? 0 : homeAt.current;
  }, [room]);

  // "/" finds a device, as in other places with a search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || editing || t.closest("input, textarea, select, [contenteditable], [role=dialog]") || document.querySelector("[role=dialog]")) return;
      e.preventDefault();
      setSheet("find");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [editing]);

  const open = useCallback((key: string) => {
    // A device opened from a list: the list makes way for it.
    setSheet(null);
    setOpenKey(key);
  }, []);
  const manage = home.can_manage;
  const box = home.boxes[0];
  const any = home.entities.length > 0;
  return (
    <DoProvider home={home} open={open} room={go}>
      <TopNav
        title={
          room ? (
            <button type="button" className="-ml-2 inline-flex h-11 items-center gap-0.5 rounded-xl pl-1 pr-3 hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" aria-label="Back to Home" onClick={() => go(null)}>
              <ChevronLeft className="h-5 w-5" aria-hidden />Home
            </button>
          ) : (
            home.name
          )
        }
        actions={
          <div className="hm -mr-2 flex items-center">
            {any && !editing && <IconButton icon={Search} label="Find a device" onClick={() => setSheet("find")} />}
            {manage && any && !room && !editing && <IconButton icon={Plus} label="Add a device" className="max-sm:!hidden" onClick={() => setAdding(true)} />}
            {any && !room && <IconButton icon={SlidersHorizontal} label="Customise this page" pressed={editing} onClick={() => setCustomise((n) => n + 1)} />}
            {!editing && <IconButton icon={Settings} label="Home settings" onClick={() => setSettings("menu")} />}
          </div>
        }
      />
      <div ref={scroller} className="hm min-h-0 flex-1 overflow-y-auto">
        <div className="hm-page">
          {stale && <p role="alert" className="hm-muted mb-4">Promptly can't be reached right now. <button type="button" className="hm-link" onClick={onRetry}>Try again</button></p>}
          {homes.length > 1 && !room && !editing && (
            <div role="tablist" aria-label="Your homes" className="hm-tabs">
              {homes.map((h) => <button key={h.id} type="button" role="tab" aria-selected={h.id === home.id} onClick={() => onPick(h.id)} className="hm-chip">{h.name}</button>)}
            </div>
          )}
          {room ? (
            <>
              {reachOf(home) !== "well" && <Headline home={home} onSheet={setSheet} onSettings={setSettings} />}
              <RoomPage home={home} id={room} />
            </>
          ) : !box ? (
            <FirstRun lit={1} title="Connect your home" say={manage ? "Connect your Home Assistant and its devices show here, room by room. Everyone in this home, its PIN, your page and your automations are still here." : "It isn't connected to a Home Assistant right now. Its owner or a co-owner can connect it."}>
              {manage && <ConnectForm verb="Connect" onSend={(body) => homeApi.connect({ ...body, home_id: home.id }).then((r) => onConnected(r.home_id))} />}
            </FirstRun>
          ) : !any && box.online ? (
            <FirstRun lit={5} title="Connected, and empty" say={manage ? "There are no devices in your Home Assistant yet. What you add there shows here by itself, room by room." : "There are no devices in this home yet."}>
              {manage && <OpenHomeAssistant home={home}>Add one in Home Assistant</OpenHomeAssistant>}
            </FirstRun>
          ) : (
            <Board
              home={home}
              head={<Headline home={home} onSheet={setSheet} onSettings={setSettings} />}
              customise={customise}
              onSheet={setSheet}
              onSettings={setSettings}
              onEditing={setEditing}
            />
          )}
        </div>
      </div>
      <DeviceSheet home={home} entity={opened} onClose={() => setOpenKey(null)} onOpen={(other) => setOpenKey(keyOf(other))} />
      <HomeSheets home={home} open={sheet} onClose={() => setSheet(null)} />
      {box && <AddSheet open={adding} home={home} onClose={() => setAdding(false)} />}
      <HomeSettingsSheet
        view={settings}
        home={home}
        onView={setSettings}
        onAddDevice={() => { setSettings(null); setAdding(true); }}
        onLeft={() => { setSettings(null); onPick(null); }}
      />
    </DoProvider>
  );
}
