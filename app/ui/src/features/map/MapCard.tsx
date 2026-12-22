import { X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button, IconButton } from "@/components/ui";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { MapStatusResult } from "@/protocol";

/** What `map.status` said last, looked at again while the card is shown. */
export function useMapStatus(projectId: string | null | undefined): { status: MapStatusResult | null; reload: () => Promise<void> } {
  const [status, setStatus] = useState<MapStatusResult | null>(null);
  const reload = useCallback(async () => {
    if (!projectId) return;
    try {
      setStatus(await call("map.status", { project_id: projectId }));
    } catch {
      // The card says nothing it does not know.
    }
  }, [projectId]);
  useEffect(() => {
    setStatus(null);
    void reload();
  }, [reload]);
  const writing = status?.writing ?? false;
  // Notes come and go as agents write them and as files change: look again now and then,
  // and often while notes are being written.
  useEffect(() => {
    const timer = window.setInterval(() => void reload(), writing ? 4000 : 20_000);
    return () => window.clearInterval(timer);
  }, [writing, reload]);
  return { status, reload };
}

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/**
 * The project's map, for the person: how much of the code is listed, how many folders have a
 * note that still holds, and what was decided. Notes are written by the project's memory agent.
 */
export function MapCard({ projectId, compact = false, className }: { projectId: string; compact?: boolean; className?: string }) {
  const { status, reload } = useMapStatus(projectId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (!status) return null;

  const missing = status.areas - status.noted;
  const write = async () => {
    setBusy(true);
    setError(null);
    setSaid(null);
    try {
      const done = await call("map.refresh", { project_id: projectId });
      setSaid(done.started ? "The memory agent is writing notes." : "Nothing to write just now.");
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const forget = async (at: number) => {
    try {
      await call("map.forget_decision", { project_id: projectId, at });
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <section aria-label="Project memory" className={cn("flex flex-col gap-2", compact ? "text-xs" : "text-sm", className)}>
      <p className="text-fg-muted">
        {status.files === 0 ? "No files in the project yet." : `${status.files.toLocaleString()} files listed from the code itself.`}{" "}
        {status.areas === 0
          ? ""
          : status.noted === status.areas
          ? `All ${status.areas} folders have a note that holds.`
          : `${status.noted} of ${status.areas} folders have a note that holds.`}
      </p>
      {missing > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {status.has_agent ? (
            <Button size="sm" loading={busy || status.writing} onClick={() => void write()}>
              {status.writing ? "Writing notes" : `Write ${missing} missing ${missing === 1 ? "note" : "notes"}`}
            </Button>
          ) : (
            <span className="text-xs text-fg-subtle">Choose a memory agent to have notes written. Without one the team still gets the lists of files and what each defines.</span>
          )}
          {said ? <span className="text-xs text-fg-subtle">{said}</span> : null}
        </div>
      ) : null}
      {missing > 0 && status.unnoted.length > 0 && !compact ? (
        <p className="text-xs text-fg-subtle">
          No note, or a file changed since: <span className="font-mono">{status.unnoted.slice(0, 6).map((p) => p || "(top)").join(", ")}</span>
          {missing > 6 ? ` and ${missing - 6} more` : ""}
        </p>
      ) : null}
      {error ? <p className="text-xs text-danger-text">{error}</p> : null}
      <div>
        <h4 className="text-xs font-medium text-fg">Decided so far</h4>
        {status.decisions.length === 0 ? (
          <p className="mt-1 text-xs text-fg-subtle">Nothing yet. The orchestrator writes a decision down when one is made.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-1">
            {status.decisions.slice(0, compact ? 5 : 30).map((d) => (
              <li key={d.at} className="group flex items-start gap-2 text-xs">
                <span className="w-12 shrink-0 text-fg-subtle">{day(d.at)}</span>
                <span className="min-w-0 flex-1 text-fg-muted">{d.text}</span>
                <IconButton label="Remove this decision" size="sm" icon={<X />} className="touch-shown opacity-0 focus:opacity-100 group-hover:opacity-100" onClick={() => void forget(d.at)} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
