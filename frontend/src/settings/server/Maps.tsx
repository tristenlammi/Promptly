import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { apiClient } from "@/api/client";
import { Button } from "@/components/shared/Button";
import { EmptyState } from "@/components/shared/EmptyState";
import { MapsRegionsCard } from "@/maps/regions/MapsRegionsCard";
import { useMapRegionsState } from "@/maps/regions/api";
import { apiErrorMessage } from "@/utils/apiError";

import { More, Row, Rows } from "../parts";
import { SaveLine, Secret, useDraft, Watch, WithSettings, type ServerSettings } from "./form";

interface Status {
  ready: boolean;
  building: boolean;
  step: string | null;
  failed: boolean;
  addresses: "ok" | "missing" | "unknown";
  overdue_days: number;
  /** What phones download, counts only. */
  offline?: { state: "off" | "building" | "waiting" | "failed" | "ready"; squares: number; bytes: number; built_at?: string | null; areas?: number; people?: number };
}

const useStatus = () => useQuery({ queryKey: ["maps-data-status"], queryFn: async () => (await apiClient.get<Status>("/maps/data-status")).data, staleTime: 60_000, retry: false }).data;

/** The maps this server keeps, traffic, and maps for phones without signal. */
export function Maps() {
  const status = useStatus();
  const { data: regions, isLoading } = useMapRegionsState();
  return (
    <>
      <Warnings status={status} />
      {!isLoading && !regions?.available && <EmptyState compact title="Maps isn't on" description="Turn it on with MAPS in this server's settings file, and start it again." />}
      <MapsRegionsCard />
      <WithSettings>{(s) => <Traffic {...s} />}</WithSettings>
      <Offline status={status} />
    </>
  );
}

/** Quiet while all is well, and when maps were never set up. */
function Warnings({ status }: { status?: Status }) {
  if (!status) return null;
  return (
    <>
      {status.addresses === "missing" && <Watch title="Search doesn't know house numbers">The last download of addresses failed. Streets and places work. It's tried again at the next monthly update.</Watch>}
      {status.failed && (
        <Watch title="The last update of the maps failed">
          It stopped at the {status.step ?? "unknown"} step. {status.ready ? "The maps you have stay in use." : "Maps work once it finishes."} It's tried again by itself; the log of the Promptly-Maps container says more.
        </Watch>
      )}
      {status.offline?.state === "failed" && <Watch title="Maps for phones weren't made">Phones keep the areas they have, and can't get new ones. It's tried again at the next monthly update.</Watch>}
      {status.overdue_days > 0 && <Watch title="The maps weren't updated">They're {status.overdue_days} days late. Maps work, without new roads and places. See if the Promptly-Maps container runs.</Watch>}
    </>
  );
}

function Traffic({ now, busy, save }: ServerSettings) {
  const [form, set, undo, changed] = useDraft({ key: "", remove: false });
  const [testing, setTesting] = useState(false);
  const [said, setSaid] = useState("");
  const kept = !!now.maps_traffic_key_set;
  const test = async () => {
    setTesting(true);
    try {
      const { data } = await apiClient.post<{ ok: boolean; message: string; used_today?: number; daily_limit?: number }>("/maps/traffic/test");
      setSaid(`${data.message}${data.used_today !== undefined && data.daily_limit ? ` ${data.used_today.toLocaleString()} of ${data.daily_limit.toLocaleString()} requests used today.` : ""}`);
    } catch (e) {
      setSaid(apiErrorMessage(e, "Couldn't test the key."));
    } finally {
      setTesting(false);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <Rows title="Traffic" hint="Delays, crashes and closed roads, from TomTom. TomTom sees this server and the area, not who drives or where to.">
        <Secret at="maps-traffic" title="TomTom API key" detail={said || (kept ? "Traffic is on." : "Without one, Maps works without traffic.")} kept={kept} value={form.key} onChange={(v) => set({ key: v })} remove={form.remove} onRemove={(v) => set({ remove: v, key: "" })} busy={busy} placeholder="From your TomTom account" />
      </Rows>
      <SaveLine
        changed={changed}
        busy={busy}
        onUndo={undo}
        onSave={async () => {
          setSaid("");
          if (await save({ maps_traffic_key: form.remove ? "" : form.key.trim() })) undo();
        }}
        extra={
          kept && (
            <Button size="sm" loading={testing} disabled={busy || changed} onClick={() => void test()}>
              Test the key
            </Button>
          )
        }
      />
      <More label="Before you use it">
        <Rows>
          <Row title="One place is named" detail="More details at a place asks TomTom about that place by its name." />
          <Row title="How often it asks" detail="Closed roads are checked at the start, every 10 minutes on the way, and after a wrong turn at most every 5. When the day's requests are used up, directions go on without them until tomorrow." />
          <Row title="TomTom's free account" detail="It is for trying out only. For directions while driving, day to day, TomTom wants to give written permission." />
        </Rows>
      </More>
    </div>
  );
}

const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);

/** Whether phones can keep a map for where there's no signal, and what that takes. */
function Offline({ status }: { status?: Status }) {
  const offline = status?.offline;
  if (!status || !offline || (!status.ready && !status.building)) return null;
  const made = offline.built_at ? new Date(offline.built_at).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }) : null;
  const [word, detail] = {
    ready: ["Ready", `${offline.squares.toLocaleString()} squares${made ? `, made ${made}` : ""}. A phone takes only the ones it needs.`],
    off: ["Off", "Turned off with MAPS_OFFLINE=0 for the maps container. Phones keep the areas they have."],
    building: ["Being made", "Phones can take them when this update is done."],
    waiting: ["Not made yet", "The next monthly update makes them."],
    failed: ["Failed", "Phones keep the areas they have. It's tried again at the next update."],
  }[offline.state];
  return (
    <Rows title="Maps for phones without signal" hint="People choose areas in Maps; the Android app keeps them. Made again each month, about 5 GB, and they count for nobody's storage.">
      <div data-testid="maps-offline-status">
        <Row at="maps-offline" title="State" detail={detail}>
          <span className="ui-row-right">{word}</span>
        </Row>
        <Row title="Disk">
          <span className="ui-row-right">{offline.state === "ready" ? `${size(offline.bytes)} for all your maps` : "None in use"}</span>
        </Row>
        <Row title="Areas">
          <span className="ui-row-right">
            {offline.areas ? `${offline.areas.toLocaleString()} saved by ${(offline.people ?? 0).toLocaleString()} ${offline.people === 1 ? "person" : "people"}` : "Nobody has saved one yet"}
          </span>
        </Row>
      </div>
    </Rows>
  );
}
