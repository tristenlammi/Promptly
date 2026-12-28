import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Plus, Radio, Router, Search, Settings, SlidersHorizontal, X, type LucideIcon } from "lucide-react";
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
import { AddBoxSheet, codeFromAddress } from "./AddBoxSheet";
import { AddDeviceSheet } from "./AddDeviceSheet";
import { Board } from "./board/Board";
import { DeviceSheet } from "./DeviceSheet";
import { FirstRun } from "./FirstRun";
import { Headline } from "./Headline";
import { HomeSettingsSheet, type SettingsView } from "./HomeSettingsSheet";
import { HomeSheets, type SheetName } from "./HomeSheets";
import "./home.css";
import { keyOf } from "./kinds";
import { homesQuery, HOMES_KEY, useLive } from "./live";
import { RoomPage } from "./RoomPage";
import { SortSheet } from "./SortSheet";
import { reachOf } from "./state";
import { noteLine } from "./words";

/**
 * Home: how your home is, and everything in it a tap away.
 *
 * At the top, in words, whether anything needs a look, with what puts it
 * right. Then the page (``board/Board``): scenes, the devices used most, and
 * a card for each room lit by its own lamps; each person arranges their own.
 * A tap turns a thing on or off; dragging along a light dims it; holding it,
 * or its "…", opens the rest. A room's card opens the room (``RoomPage``,
 * ``?room=``). Unlocking or opening takes a held button, and the home's PIN
 * if it has one (``Careful``). Rooms, people, automations, music, the PIN
 * and the box are under Home settings.
 *
 * Live: while the page is in front it asks the server every two seconds
 * whether anything changed (``live.ts``), and only what changed is drawn
 * again (``alike.ts``).
 */

export function HomePage() {
  const qc = useQueryClient();
  const { data: on, isLoading: checking } = useQuery({ queryKey: ["home", "available"], queryFn: homeApi.available, staleTime: 5 * 60_000 });
  const { data: homes, isLoading, isError, refetch } = useQuery({ ...homesQuery, enabled: on === true });
  const { data: bundled } = useQuery({ queryKey: ["home", "bundled"], queryFn: homeApi.bundled, enabled: on === true, staleTime: 5 * 60_000 });
  const [picked, setPicked] = useState<string | null>(null);
  const [adding, setAdding] = useState(() => codeFromAddress() !== "");
  const home = useMemo(() => homes?.find((h) => h.id === picked) ?? homes?.[0] ?? null, [homes, picked]);
  useLive(home);

  const addBox = (
    <AddBoxSheet
      open={adding}
      home={home}
      onClose={() => {
        setAdding(false);
        if (window.location.hash.includes("claim=")) history.replaceState(null, "", window.location.pathname + window.location.search);
      }}
      onAdded={(homeId) => {
        setPicked(homeId);
        void qc.invalidateQueries({ queryKey: HOMES_KEY });
      }}
    />
  );
  if (home) {
    return (
      <>
        <OneHome key={home.id} home={home} homes={homes ?? []} onPick={setPicked} onAddBox={() => setAdding(true)} stale={isError} onRetry={() => void refetch()} />
        {addBox}
      </>
    );
  }
  return (
    <>
      <TopNav title="Home" />
      <div className="hm min-h-0 flex-1 overflow-y-auto">
        <div className="hm-page">
          {checking || (on && isLoading) ? (
            <div className="hm-tiles" aria-hidden>{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-[118px] !rounded-[20px]" />)}</div>
          ) : on === false ? (
            <EmptyState icon={<Router className="h-5 w-5" />} title="Promptly Home isn't turned on" description="Whoever looks after this Promptly can turn it on in Admin → Home." />
          ) : isError ? (
            <p role="alert" className="hm-muted">Couldn't load your home. <button type="button" className="hm-link" onClick={() => void refetch()}>Try again</button></p>
          ) : bundled === false ? (
            <FirstRun lit={1} title="Add your home box" say="A home box is a small computer that lives in your home and connects your lights, plugs and other devices to Promptly. Plug it in, then type the code from its card.">
              <button type="button" className="hm-btn go" onClick={() => setAdding(true)}><Plus className="h-[18px] w-[18px]" aria-hidden />Add a home box</button>
              <p className="hm-muted mt-4 text-[13px]">No box? Ask whoever looks after this Promptly.</p>
            </FirstRun>
          ) : (
            <FirstRun lit={1} title="You're not in a home yet" say="Ask whoever set up Home on this Promptly to add you. They open Home, then Home settings, and add your username under People.">
              <button type="button" className="hm-link !ml-0 !px-0 text-[13px]" onClick={() => setAdding(true)}>I have a separate home box with a code</button>
            </FirstRun>
          )}
        </div>
      </div>
      {addBox}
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

function OneHome({ home, homes, onPick, onAddBox, stale, onRetry }: { home: Home; homes: Home[]; onPick: (id: string | null) => void; onAddBox: () => void; /** The last look at the homes failed. */ stale: boolean; onRetry: () => void }) {
  const [params, setParams] = useSearchParams();
  const asked = params.get("room");
  const room = asked && home.areas.some((a) => a.id === asked) ? asked : null;
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SheetName | null>(null);
  const [settings, setSettings] = useState<SettingsView | null>(() => (params.get("open") === "automations" ? "automations" : null));
  const [addingDevice, setAddingDevice] = useState(false);
  const [sorting, setSorting] = useState(false);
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
  const ready = home.boxes.some((b) => b.ready);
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
            {manage && ready && !room && !editing && <IconButton icon={Plus} label="Add a device" className="max-sm:!hidden" onClick={() => setAddingDevice(true)} />}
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
              {reachOf(home) !== "well" && <Headline home={home} onSheet={setSheet} />}
              <RoomPage home={home} id={room} />
            </>
          ) : home.boxes.length === 0 ? (
            <FirstRun lit={1} title="This home has no box yet" say={manage ? "Its box connects your devices to Promptly. Add one with the code on its card." : "Its owner or a co-owner can add one."}>
              {manage && <button type="button" className="hm-btn go" onClick={onAddBox}>Add a home box</button>}
            </FirstRun>
          ) : !any && ready ? (
            <>
              <Notes home={home} />
              <FirstRun lit={5} title="No devices yet" say={manage ? "Your home is connected. Add your lights, plugs and bridges, and they'll show here, room by room." : "This home has no devices yet. Its owner or a co-owner can add them."}>
                {manage && <button type="button" className="hm-btn go" onClick={() => setAddingDevice(true)}><Plus className="h-[18px] w-[18px]" aria-hidden />Add a device</button>}
              </FirstRun>
            </>
          ) : (
            <Board
              home={home}
              head={<><Headline home={home} onSheet={setSheet} /><Notes home={home} /></>}
              customise={customise}
              onSheet={setSheet}
              onSettings={setSettings}
              onSort={() => setSorting(true)}
              onEditing={setEditing}
            />
          )}
        </div>
      </div>
      <DeviceSheet home={home} entity={opened} onClose={() => setOpenKey(null)} onOpen={(other) => setOpenKey(keyOf(other))} />
      <HomeSheets home={home} open={sheet} onClose={() => setSheet(null)} />
      <AddDeviceSheet open={addingDevice} home={home} onClose={() => setAddingDevice(false)} onSort={() => setSorting(true)} />
      <SortSheet open={sorting} home={home} onClose={() => setSorting(false)} />
      <HomeSettingsSheet
        view={settings}
        home={home}
        onView={setSettings}
        onAddDevice={() => { setSettings(null); setAddingDevice(true); }}
        onAddBox={() => { setSettings(null); onAddBox(); }}
        onLeft={() => { setSettings(null); onPick(null); }}
      />
    </DoProvider>
  );
}

/** Something was tidied up for whoever runs the home: said once, until "Got it". */
function Notes({ home }: { home: Home }) {
  const qc = useQueryClient();
  const gotIt = useMutation({
    mutationFn: (boxId: string) => homeApi.clearNote(home.id, boxId),
    onMutate: (boxId) => qc.setQueryData<Home[]>(HOMES_KEY, (old) => old?.map((h) => (h.id === home.id ? { ...h, boxes: h.boxes.map((b) => (b.id === boxId ? { ...b, note: null } : b)) } : h))),
  });
  if (!home.can_manage) return null;
  return (
    <>
      {home.boxes.filter((b) => b.note).map((b) => (
        <div key={b.id} role="status" className="mb-5 flex items-start gap-3 rounded-[20px] border border-[var(--border)] py-2 pl-4 pr-1.5">
          <Radio className="mt-3 h-[18px] w-[18px] shrink-0 text-[var(--text-muted)]" aria-hidden />
          <p className="min-w-0 flex-1 py-2.5">{noteLine(b.note!)}</p>
          <button type="button" aria-label="Got it" title="Got it" onClick={() => gotIt.mutate(b.id)} className="hm-top"><X className="h-4 w-4" aria-hidden /></button>
        </div>
      ))}
    </>
  );
}
