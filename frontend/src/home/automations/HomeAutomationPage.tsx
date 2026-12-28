import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { homeAutomationsApi } from "@/api/homeAutomations";
import { TopNav } from "@/components/layout/TopNav";
import { confirm } from "@/components/shared/ConfirmDialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { Skeleton } from "@/components/shared/Skeleton";

import { DoProvider } from "../act";
import { DeviceSheet } from "../DeviceSheet";
import "../home.css";
import { keyOf } from "../kinds";
import { homesQuery, useLive } from "../live";
import { HomeFlowEditor } from "./HomeFlowEditor";

/**
 * One home automation, in its flow editor (``/home/automations/:home/:id``).
 * Anyone in the home can look and run it; whoever looks after the home can
 * change it.
 */
export function HomeAutomationPage() {
  const { homeId = "", autoId = "" } = useParams();
  const homes = useQuery(homesQuery);
  const auto = useQuery({ queryKey: ["home", "automation", homeId, autoId], queryFn: () => homeAutomationsApi.get(homeId, autoId), retry: false });
  const home = homes.data?.find((h) => h.id === homeId);
  useLive(home ?? null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const navigate = useNavigate();
  const dirty = useRef(false);
  const back = (
    <Link
      to="/home?open=automations"
      aria-label="Back to automations"
      onClick={async (e) => {
        // Changes that aren't saved: ask before walking away from them.
        if (!dirty.current) return;
        e.preventDefault();
        if (await confirm({ title: "Leave without saving?", message: "The changes you've made to this automation haven't been saved.", confirmLabel: "Leave", cancelLabel: "Stay" })) navigate("/home?open=automations");
      }}
      className="-ml-2 inline-flex h-11 min-w-0 max-w-full items-center gap-0.5 rounded-xl pl-1 pr-3 hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
    >
      <ChevronLeft className="h-5 w-5 shrink-0" aria-hidden /><span className="truncate">{auto.data?.name ?? "Automations"}</span>
    </Link>
  );

  if (homes.isLoading || auto.isLoading) {
    return (
      <>
        <TopNav title={back} />
        <div className="mx-auto w-full max-w-3xl px-4 py-6">
          <Skeleton className="h-64 rounded-2xl" />
        </div>
      </>
    );
  }
  if (!home || !auto.data) {
    return (
      <>
        <TopNav title={back} />
        <div className="mx-auto w-full max-w-3xl px-4 py-10">
          <EmptyState title="That automation isn't here" description="It may have been deleted, or it belongs to a home you're not in." />
        </div>
      </>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TopNav title={back} subtitle={auto.data.can_edit ? undefined : "Only the home's owner or a co-owner can change it"} />
      <DoProvider home={home} open={setOpenKey} room={() => undefined}>
        <HomeFlowEditor home={home} automation={auto.data} onDirtyChange={(d) => (dirty.current = d)} />
        <DeviceSheet home={home} entity={home.entities.find((e) => keyOf(e) === openKey) ?? null} onClose={() => setOpenKey(null)} onOpen={(e) => setOpenKey(keyOf(e))} />
      </DoProvider>
    </div>
  );
}
