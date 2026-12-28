import { Bot } from "lucide-react";

import type { HomeAction, HomeEntity } from "@/api/home";
import { cn } from "@/utils/cn";

import { can } from "../kinds";
import type { Go } from "./parts";

export function VacuumControls({ e, dead, go }: { e: HomeEntity; dead: boolean; go: Go }) {
  const told = Array.isArray(e.x?.can);
  const cleaning = e.state === "cleaning";
  const row: { action: HomeAction; label: string; show: boolean; main?: boolean }[] = [
    { action: "start", label: e.state === "paused" ? "Carry on" : "Start cleaning", show: can(e, "start") && !cleaning, main: true },
    { action: "pause", label: "Pause", show: can(e, "pause") && cleaning },
    { action: "dock", label: "Send home", show: can(e, "dock") && e.state !== "docked", main: cleaning },
    { action: "stop", label: "Stop", show: told && can(e, "stop") && (cleaning || e.state === "returning" || e.state === "paused") },
    { action: "locate", label: "Find it", show: told && can(e, "locate") },
  ];
  const shown = row.filter((r) => r.show);
  return (
    <>
      <div className="hm-door"><span className="hm-bolt"><Bot width={54} height={54} aria-hidden /></span></div>
      {shown.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {shown.map((r) => <button key={r.action} type="button" className={cn("hm-btn min-w-[45%] flex-1", r.main && "go")} disabled={dead} onClick={() => go(r.action)}>{r.label}</button>)}
        </div>
      )}
      {typeof e.x?.bat === "number" && <p className="hm-muted text-center">Battery {Math.round(e.x.bat)}%</p>}
    </>
  );
}

export function ValveControls({ e, dead, go }: { e: HomeEntity; dead: boolean; go: Go }) {
  return (
    <div className="flex gap-2">
      <button type="button" className="hm-btn hm-grow" disabled={dead || e.state === "open"} onClick={() => go("open")}>Open</button>
      <button type="button" className="hm-btn hm-grow" disabled={dead || e.state === "closed"} onClick={() => go("close")}>Close</button>
    </div>
  );
}
