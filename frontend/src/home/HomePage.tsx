import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, House, Plus, Search, Settings, SlidersHorizontal, Undo2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { homeApi, type Home } from "@/api/home";
import { Button } from "@/components/shared/Button";
import { EmptyState } from "@/components/shared/EmptyState";
import { IconButton } from "@/components/shared/IconButton";
import { PageHeader } from "@/components/shared/PageHeader";
import { Skeleton } from "@/components/shared/Skeleton";

import { useDo } from "./act";
import { HomeBoard } from "./board/HomeBoard";
import { useLayout } from "./board/useLayout";
import { ConnectForm } from "./ConnectForm";
import { FirstRun } from "./FirstRun";
import { Headline } from "./Headline";
import { HomeSettingsSheet, type SettingsView } from "./HomeSettingsSheet";
import "./home.css";
import { AddSheet, OpenHomeAssistant } from "./homeAssistant";
import { homesQuery, HOMES_KEY, useLive } from "./live";
import { Windows } from "./Windows";

/**
 * Home: how your home is, and everything in it a tap away.
 *
 * At the top, in a line, whether anything needs a look, with what puts it
 * right. Then the page (``board/HomeBoard``): cards on the same grid as
 * Today's, each person their own. A card's switch or slider works right
 * there; pressing the card opens it in a window (``Windows``): a device, a
 * sensor's graph, a room (``?room=``), a list. Unlocking or opening takes a
 * held button, and the home's PIN if it has one (``Careful``). People, the
 * order of the rooms, automations, the PIN and the connection are under
 * Home settings.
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
      <PageHeader title="Home" />
      <div className="hm min-h-0 flex-1 overflow-y-auto">
        <div className="hm-page">
          {checking || (on && isLoading) ? (
            <div className="grid grid-cols-2 gap-3.5 md:grid-cols-4" aria-hidden>{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-[154px] !rounded-[24px]" />)}</div>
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

interface OneProps {
  home: Home;
  homes: Home[];
  onPick: (id: string | null) => void;
  onConnected: (homeId: string) => Promise<void>;
  /** The last look at the homes failed. */
  stale: boolean;
  onRetry: () => void;
}

/** The windows go around the whole page, and which room is open is in its address. */
function OneHome(props: OneProps) {
  const { home } = props;
  const [params, setParams] = useSearchParams();
  const asked = params.get("room");
  const room = asked !== null && (asked === "" || home.areas.some((a) => a.id === asked)) ? asked : null;
  const toRoom = useCallback(
    (to: string | null) => {
      const now = new URLSearchParams(window.location.search).get("room");
      // (Closing it is not a step to go Back to.)
      if (to !== now) setParams((p) => { if (to !== null) p.set("room", to); else p.delete("room"); return p; }, { replace: now !== null });
    },
    [setParams],
  );
  return (
    <Windows home={home} room={room} onRoom={toRoom}>
      <Page {...props} opens={params.get("open")} />
    </Windows>
  );
}

function Page({ home, homes, onPick, onConnected, stale, onRetry, opens }: OneProps & { opens: string | null }) {
  const [, setParams] = useSearchParams();
  const { sheet } = useDo();
  const [settings, setSettings] = useState<SettingsView | null>(() => ({ automations: "automations", settings: "menu" }[opens ?? ""] as SettingsView | undefined) ?? null);
  const [adding, setAdding] = useState(false);
  const [custom, setCustom] = useState(false);
  const [max, setMax] = useState(1158);
  const box = home.boxes[0];
  const any = home.entities.length > 0;
  const editing = custom && any;
  const layout = useLayout(home, editing);

  // ``?open=automations`` (back from the editor) opens the list once.
  useEffect(() => {
    if (opens !== null) setParams((p) => { p.delete("open"); return p; }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // "/" finds a device, as in other places with a search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || editing || t.closest("input, textarea, select, [contenteditable], [role=dialog]") || document.querySelector("[role=dialog]")) return;
      e.preventDefault();
      sheet("find");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [editing, sheet]);

  const manage = home.can_manage;
  const few = homes.length > 1 && homes.length < 5;
  return (
    <>
      <PageHeader
        title={home.name}
        sections={few && !editing ? homes.map((h) => ({ value: h.id, label: h.name })) : undefined}
        section={home.id}
        onSection={onPick}
        end={
          editing ? (
            <>
              <IconButton icon={Undo2} label="Undo" disabled={!layout.canUndo} onClick={layout.undo} />
              <Button size="sm" variant="primary" leftIcon={<Check className="h-4 w-4" />} onClick={() => setCustom(false)}>Done</Button>
            </>
          ) : any ? (
            <>
              <IconButton icon={Search} label="Find a device" onClick={() => sheet("find")} />
              <IconButton icon={SlidersHorizontal} label="Customise" onClick={() => setCustom(true)} />
            </>
          ) : undefined
        }
        more={editing ? undefined : [manage && any && { label: "Add a device", icon: Plus, onSelect: () => setAdding(true) }, { label: "Home settings", icon: Settings, onSelect: () => setSettings("menu") }]}
      />
      <div className="hm promptly-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div className={any ? "hm-page wide" : "hm-page"}>
          {stale && <p role="alert" className="hm-muted mb-4">Promptly can't be reached right now. <button type="button" className="hm-link" onClick={onRetry}>Try again</button></p>}
          {homes.length > 4 && !editing && (
            <div role="tablist" aria-label="Your homes" className="hm-tabs">
              {homes.map((h) => <button key={h.id} type="button" role="tab" aria-selected={h.id === home.id} onClick={() => onPick(h.id)} className="hm-chip">{h.name}</button>)}
            </div>
          )}
          {!box ? (
            <FirstRun lit={1} title="Connect your home" say={manage ? "Connect your Home Assistant and its devices show here, room by room. Everyone in this home, its PIN, your page and your automations are still here." : "It isn't connected to a Home Assistant right now. Its owner or a co-owner can connect it."}>
              {manage && <ConnectForm verb="Connect" onSend={(body) => homeApi.connect({ ...body, home_id: home.id }).then((r) => onConnected(r.home_id))} />}
            </FirstRun>
          ) : !any && box.online ? (
            <FirstRun lit={5} title="Connected, and empty" say={manage ? "There are no devices in your Home Assistant yet. What you add there shows here by itself, room by room." : "There are no devices in this home yet."}>
              {manage && <OpenHomeAssistant home={home}>Add one in Home Assistant</OpenHomeAssistant>}
            </FirstRun>
          ) : (
            <>
              {!editing && <div className="mx-auto w-full" style={{ maxWidth: max }}><Headline home={home} onSettings={setSettings} /></div>}
              {any && <HomeBoard home={home} layout={layout} editing={editing} onMax={setMax} />}
            </>
          )}
        </div>
      </div>
      {box && <AddSheet open={adding} home={home} onClose={() => setAdding(false)} />}
      <HomeSettingsSheet
        view={settings}
        home={home}
        onView={setSettings}
        onAddDevice={() => { setSettings(null); setAdding(true); }}
        onLeft={() => { setSettings(null); onPick(null); }}
      />
    </>
  );
}
