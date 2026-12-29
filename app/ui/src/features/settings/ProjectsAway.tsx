import { useEffect, useState } from "react";
import { Button, Switch } from "@/components/ui";
import { promptly } from "@/features/promptly";
import { there, useThere } from "@/features/there";
import { longAgo } from "@/lib/format";
import type { PpProjectsAway } from "@/lib/shell";
import { Row } from "./ui";

/**
 * The computers that let this one in, and are not let in here. One yes, and the devices they
 * know come along: without it somebody would have to be at this computer for the first one.
 */
function useCouldCome(projects: PpProjectsAway): { id: string; name: string }[] {
  const computers = useThere((s) => s.computers);
  const [may, setMay] = useState<string[]>([]);
  const ids = computers.map((c) => c.id).join(" ");
  useEffect(() => {
    let stale = false;
    const all = projects.on && ids ? ids.split(" ") : [];
    void Promise.all(all.map((computer) => there("may_let_back", { computer }).catch(() => false))).then((said) => {
      if (!stale) setMay(all.filter((_, i) => said[i] === true));
    });
    return () => {
      stale = true;
    };
  }, [projects, ids]);
  return computers.filter((c) => may.includes(c.id));
}

/** Opening this computer's projects from Promptly on another device: the switch, and who may. */
export function ProjectsAway({ projects, run }: { projects: PpProjectsAway; run: (what: () => Promise<void> | undefined) => Promise<void> }) {
  const could = useCouldCome(projects);
  return (
    <>
      <Row
        label="Open these projects in Promptly"
        hint="Promptly on your phone and other computers then shows Projects at the top: talk to your orchestrator, watch its helpers and approve what they ask. Each device has to be let in once, here or on a device that already is. It works while this computer is on and awake and this app is running."
      >
        <Switch aria-label="Open these projects in Promptly" checked={projects.on} onChange={(on) => void run(() => promptly()?.projects?.(on))} />
      </Row>
      {could.map((c) => (
        <Row key={c.id} label={`Let ${c.name} open them too?`} hint="It let this computer in. The devices it knows, such as your phone, can then come in here without asking.">
          <Button size="sm" variant="primary" onClick={() => void run(() => there("let_back", { computer: c.id }).then(() => {}))}>
            Let it in
          </Button>
        </Row>
      ))}
      {projects.on && projects.devices.length > 0 ? (
        <Row label="Devices that may open them" stack>
          <ul className="flex flex-col divide-y divide-border-subtle rounded-card border border-border bg-surface">
            {projects.devices.map((d) => (
              <li key={d.id} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm text-fg">{d.name}</div>
                  <div className="text-xs text-fg-subtle">Last used {longAgo(d.used * 1000)}</div>
                </div>
                <Button size="sm" aria-label={`Remove ${d.name}`} onClick={() => void run(() => promptly()?.removeDevice?.(d.id))}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-fg-subtle">Removing a device counts for this computer. Do the same at your other computers to keep it out everywhere.</p>
        </Row>
      ) : null}
    </>
  );
}
