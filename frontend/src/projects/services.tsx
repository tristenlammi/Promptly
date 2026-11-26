import { Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { apiClient } from "@/api/client";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

/**
 * A Docker project's services: what its compose file runs in the sandbox,
 * each one's state and health, and the ports it publishes.
 *
 * This file stands by itself (its fetching is in here, and it imports nothing
 * else from the Projects pages): the Preview pane embeds ``ServicesList`` as
 * it is, and so do the project's settings. The list is asked of the computer
 * when it is opened and when Refresh is pressed, never on a timer: answering
 * runs a command there, which can take up to 20 seconds.
 *
 * "Preview" on a published port calls ``onPreview(port)``: whoever draws the
 * list opens the live preview on it (``preview.open {port}``: a published
 * port is on the sandbox's own loopback, so it is opened like any other port
 * of the project). One preview is shown at a time, so pressing it for another
 * service switches the pane to that one. With no ``onPreview`` the ports are
 * listed and no button is drawn.
 */

export interface ServicePort {
  /** The port on the sandbox's own loopback: the one a preview opens. */
  published: number;
  /** The port inside the container. */
  target: number;
  protocol: "tcp" | "udp" | string;
}

export interface Service {
  service: string;
  /** The container's name. */
  name: string;
  /** Compose's own word: running, exited... */
  state: string;
  /** Compose's health word, or "". */
  health: string;
  ports: ServicePort[];
}

export interface Services {
  /** False: there is no Docker in the sandbox, or no sandbox is running. */
  docker: boolean;
  /** False: no compose file in that folder, or the Docker inside did not answer (``note`` says). */
  compose: boolean;
  services: Service[];
  note: string | null;
}

/** ``GET /api/projects/{id}/services``. 409 with a plain sentence when the computer is away or its Promptly Desktop is too old. */
export function fetchServices(projectId: string, dir?: string): Promise<Services> {
  return apiClient
    .get<Services>(`/projects/${projectId}/services`, { params: dir ? { dir } : {}, timeout: 40_000 })
    .then((r) => ({ docker: r.data.docker === true, compose: r.data.compose === true, services: Array.isArray(r.data.services) ? r.data.services : [], note: r.data.note ?? null }));
}

/** Why a published port can't be shown in the preview, or null when it can. */
export function cantPreview(port: Pick<ServicePort, "published" | "protocol">): string | null {
  if (String(port.protocol).toLowerCase() !== "tcp") return "can't be previewed: it isn't a TCP port";
  if (!(port.published >= 1024)) return "can't be previewed: only ports from 1024 up can be";
  return null;
}

/** What to say when there is nothing to list, or null when there are services. */
export function emptyWords(s: Pick<Services, "docker" | "compose" | "services">): string | null {
  if (!s.docker) return "Nothing is running in the sandbox yet. Services show here once the sandbox has started and something has started them.";
  if (!s.compose) return "No compose file was found in this folder, so there are no services to list.";
  if (s.services.length === 0) return "The compose file's services haven't been started yet. Once an agent runs docker compose up, press Refresh.";
  return null;
}

const muted = "text-[var(--text-muted)]";

function stateWords(s: Pick<Service, "state" | "health">): string {
  return s.health ? `${s.state || "unknown"} · ${s.health}` : s.state || "unknown";
}

export function ServicesList({
  projectId,
  dir,
  usesDocker = true,
  onPreview,
  current = null,
  busy = false,
  load = fetchServices,
  className,
}: {
  /** The published port the preview is showing now, if any: its row says so instead of offering it again. */
  current?: number | null;
  /** A preview is being started or stopped: the buttons wait. */
  busy?: boolean;
  projectId: string;
  /** A folder inside the project that holds the compose file (default: the project folder). */
  dir?: string;
  /** False for a project that isn't a Docker project: nothing is asked, and it says so. */
  usesDocker?: boolean;
  /** Called with the published port when "Preview" is pressed: the caller opens the live preview on it. Left out: no button. */
  onPreview?: (port: number) => void;
  /** How the list is fetched (for tests). */
  load?: (projectId: string, dir?: string) => Promise<Services>;
  className?: string;
}) {
  const [data, setData] = useState<Services | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const asked = useRef(0);
  const refresh = useCallback(() => {
    const mine = ++asked.current;
    setLoading(true);
    setError(null);
    load(projectId, dir)
      .then((got) => {
        if (mine !== asked.current) return;
        setData(got);
      })
      .catch((e) => {
        if (mine !== asked.current) return;
        setError(apiErrorMessage(e, "The services couldn't be read from your computer. Try again."));
      })
      .finally(() => {
        if (mine === asked.current) setLoading(false);
      });
  }, [projectId, dir, load]);
  // Asked once when it is opened; after that only when Refresh is pressed.
  useEffect(() => {
    if (usesDocker) refresh();
    return () => {
      asked.current += 1;
    };
  }, [usesDocker, refresh]);

  if (!usesDocker) {
    return (
      <p data-testid="services" data-state="plain" className={cn("text-sm", muted, className)}>
        This isn't a Docker project, so it has no services to list.
      </p>
    );
  }
  const empty = data ? emptyWords(data) : null;
  return (
    <div data-testid="services" data-state={error ? "error" : loading && !data ? "loading" : empty ? "empty" : "list"} className={cn("flex flex-col gap-2", className)}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Services</p>
        <button
          type="button"
          onClick={refresh}
          disabled={loading}
          data-testid="services-refresh"
          className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-[var(--border)] px-2 text-xs font-medium text-[var(--text)] hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden />}
          Refresh
        </button>
      </div>
      {loading && !data && (
        <p className={cn("text-sm", muted)} role="status">
          Asking your computer… This can take a few seconds.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-[var(--text)]" data-testid="services-error">
          {error}
        </p>
      )}
      {data && !error && empty && (
        <p className={cn("text-sm", muted)} data-testid="services-empty">
          {empty}
        </p>
      )}
      {data && !error && data.note && (
        <p className={cn("text-xs", muted)} data-testid="services-note">
          What the Docker in the sandbox said: {data.note}
        </p>
      )}
      {data && !error && data.services.length > 0 && (
        <ul className="divide-y divide-[var(--border)] rounded-card border border-[var(--border)] bg-[var(--surface)]" aria-label="Services">
          {data.services.map((s) => (
            <li key={`${s.service}|${s.name}`} data-testid="service" className="flex flex-col gap-1 px-3 py-2">
              <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm text-[var(--text)]">
                <span className="min-w-0 break-all font-medium" data-testid="service-name">
                  {s.service}
                </span>
                <span className={cn("text-xs", s.state === "running" && s.health !== "unhealthy" ? "text-[var(--success)]" : muted)} data-testid="service-state">
                  {stateWords(s)}
                </span>
              </p>
              {s.name && s.name !== s.service && <p className={cn("break-all font-mono text-[11px]", muted)}>{s.name}</p>}
              {s.ports.length === 0 ? (
                <p className={cn("text-xs", muted)}>Publishes no port, so there is nothing to preview.</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {s.ports.map((p) => {
                    const why = cantPreview(p);
                    return (
                      <li key={`${p.published}/${p.protocol}`} data-testid="service-port" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text)]">
                        <span className="font-mono">
                          port {p.published}
                          {p.target && p.target !== p.published ? ` (${p.target} inside)` : ""}
                          {String(p.protocol).toLowerCase() !== "tcp" ? ` ${p.protocol}` : ""}
                        </span>
                        {why ? (
                          <span className={muted}>{why}</span>
                        ) : current === p.published ? (
                          <span className="font-medium text-[var(--success)]" data-testid="service-showing">
                            Showing in the preview
                          </span>
                        ) : onPreview ? (
                          <button
                            type="button"
                            data-testid="service-preview"
                            aria-label={`Preview ${s.service} on port ${p.published}`}
                            disabled={busy}
                            onClick={() => onPreview(p.published)}
                            className="inline-flex min-h-[28px] items-center rounded-lg bg-[#D97757] px-2.5 text-xs font-semibold text-white hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50"
                          >
                            {current ? "Show this instead" : "Preview"}
                          </button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
