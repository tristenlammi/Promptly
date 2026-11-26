import { Container } from "lucide-react";
import { useEffect, useState } from "react";

import type { Computer, Project } from "@/api/projects";
import { cn } from "@/utils/cn";

/**
 * "This project uses Docker": the switch (on the new-project page and in a
 * project's settings), what it means said honestly where it is turned on,
 * whether the project's computer can do it, the one-time offer for a folder
 * that has Docker files, and the way back from a failure that says this
 * computer can't. Nothing is fetched in here: each piece takes what to show
 * and what to call.
 */

const muted = "text-[var(--text-muted)]";
const primary = "inline-flex min-h-[36px] items-center rounded-lg bg-[#D97757] px-3 text-sm font-semibold text-white hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50";
const plain = "inline-flex min-h-[36px] items-center rounded-lg border border-[var(--border)] px-3 text-sm font-medium text-[var(--text)] hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50";

export const DOCKER_LABEL = "This project uses Docker";

/** What a Docker project is and what it costs, said where the switch is turned on. */
export const DOCKER_TRADEOFF = [
  "Agents can build images and run docker compose, databases and several services, in a Docker of the project's own. It can't see your computer's Docker or anything outside this folder.",
  "One difference from an ordinary project: Promptly can no longer guarantee that agents' commands can't change this folder's git history (.git). Promptly's own saved points are kept outside the folder, so you can still rewind.",
  "\"Stop everything\" on the computer throws away the images that were built, so the next start builds them again.",
];

export function DockerTradeoff({ className }: { className?: string }) {
  return (
    <ul data-testid="docker-tradeoff" className={cn("flex list-disc flex-col gap-1 pl-5 text-xs text-[var(--text)]", className)}>
      {DOCKER_TRADEOFF.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

/** What changing the switch does to a project that exists, asked before it is done. */
export function dockerChangeWords(to: boolean): { title: string; body: string; yes: string } {
  return to
    ? {
        title: "Turn on Docker for this project?",
        body: "The sandbox is made again. Your folder is not touched. Anything running in the sandbox stops.",
        yes: "Turn on Docker",
      }
    : {
        title: "Turn off Docker for this project?",
        body: "The sandbox is made again. Your folder is not touched. Anything running in the sandbox stops, and the images and volumes built inside it are thrown away.",
        yes: "Turn off Docker",
      };
}

// ------------------------------------------------------------------ can that computer do it

export interface DockerHint {
  /** ``unknown``: an older Promptly Desktop that doesn't say. ``unchecked``: it has not looked yet. */
  state: "available" | "unavailable" | "unchecked" | "unknown";
  /** What to say, or null when there is nothing to say. */
  text: string | null;
  /** Turning the switch on is not offered (it can always be turned off). */
  blocks: boolean;
}

/** Whether Docker projects work on a computer, from what it said when its sandbox engine last started. A hint only:
 *  the server reads the real answer when the sandbox starts. */
export function dockerHint(computer: Pick<Computer, "name" | "docker"> | null | undefined): DockerHint {
  const d = computer?.docker;
  if (!computer || !d) return { state: "unknown", text: null, blocks: false };
  const name = computer.name || "that computer";
  if (d.available) return { state: "available", text: "Docker projects: available", blocks: false };
  const reason = (d.reason ?? "").trim();
  if (/not been looked at yet/i.test(reason)) return { state: "unchecked", text: `Not checked on ${name} yet; it is checked when the sandbox first starts.`, blocks: false };
  return { state: "unavailable", text: `Docker isn't available on ${name} yet${reason ? `: ${reason}` : "."}`, blocks: true };
}

export function DockerAvailability({ computer, quietWhenAvailable = false, className }: { computer: Pick<Computer, "name" | "docker"> | null | undefined; quietWhenAvailable?: boolean; className?: string }) {
  const hint = dockerHint(computer);
  if (!hint.text || (quietWhenAvailable && hint.state === "available")) return null;
  return (
    <p data-testid="docker-availability" data-state={hint.state} className={cn("text-xs", hint.state === "unavailable" ? "text-[var(--text)]" : muted, className)}>
      {hint.text}
    </p>
  );
}

// ------------------------------------------------------------------ the question before a change

/** "Turn on Docker for this project?": what it does, and yes or no. */
export function DockerChange({ to, busy, error, onConfirm, onCancel }: { to: boolean; busy?: boolean; error?: string | null; onConfirm: () => void; onCancel: () => void }) {
  const w = dockerChangeWords(to);
  return (
    <div role="group" aria-label={w.title} data-testid="docker-confirm" data-to={to ? "on" : "off"} className="flex flex-col gap-2 rounded-card border border-[var(--warning-border)] bg-[var(--warning-bg)] p-3">
      <p className="text-sm font-semibold text-[var(--text)]">{w.title}</p>
      <p className="text-sm text-[var(--text)]">{w.body}</p>
      {to && <DockerTradeoff />}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} disabled={busy} onClick={onConfirm} data-testid="docker-confirm-yes">
          {w.yes}
        </button>
        <button type="button" className={plain} disabled={busy} onClick={onCancel} data-testid="docker-confirm-no">
          Cancel
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-[var(--danger)]" data-testid="docker-error">
          {error}
        </p>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ in a project's settings

/**
 * The switch in Project settings. It can be changed only while nothing is
 * being worked on; a change is asked about first, and nothing is switched
 * until the owner says yes.
 */
export function DockerSetting({
  project,
  busy,
  saving,
  error,
  onChange,
}: {
  project: Pick<Project, "uses_docker" | "computer">;
  /** Work is going, paused or waiting: the kind of sandbox can't change now. */
  busy: boolean;
  saving?: boolean;
  /** The server's own sentence when it refused the change. */
  error?: string | null;
  onChange: (uses: boolean) => void;
}) {
  const on = project.uses_docker === true;
  const hint = dockerHint(project.computer);
  // The change being asked about (null: none).
  const [asking, setAsking] = useState<boolean | null>(null);
  // Once it has changed, the question is over.
  useEffect(() => setAsking(null), [on]);
  const cant = busy || saving || (!on && hint.blocks);
  return (
    <div className="flex flex-col gap-2" data-testid="docker-setting">
      <label className={cn("flex items-start gap-2 text-sm text-[var(--text)]", cant && "opacity-70")}>
        <input
          type="checkbox"
          data-testid="docker-switch"
          className="mt-1 h-4 w-4 accent-[#D97757]"
          checked={on}
          disabled={cant}
          onChange={() => setAsking(!on)}
        />
        <span>{DOCKER_LABEL}</span>
      </label>
      {busy ? (
        <p className={cn("text-xs", muted)} data-testid="docker-busy">
          This can be changed once the work that is going has finished.
        </p>
      ) : (
        !on && asking === null && <p className={cn("text-xs", muted)}>For a project that needs docker compose, a database or several services. Agents get a Docker of the project's own.</p>
      )}
      <DockerAvailability computer={project.computer} />
      {on && asking === null && <DockerTradeoff />}
      {asking !== null && !busy && (
        <DockerChange
          to={asking}
          busy={saving}
          error={error}
          onConfirm={() => onChange(asking)}
          onCancel={() => setAsking(null)}
        />
      )}
      {error && asking === null && (
        <p role="alert" className="text-sm text-[var(--danger)]" data-testid="docker-error">
          {error}
        </p>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ the offer: this folder has Docker files

export function offerWords(found: string[]): string {
  return `This folder has Docker files (${found.join(", ")}). Let this project use Docker?`;
}

/**
 * Inside a project, once: its folder has Docker files, so Docker is offered.
 * "Use Docker" asks first (the sandbox is made again); "Not now" ends the
 * offer. Nothing is switched without the owner's yes.
 */
export function DockerOfferCard({
  found,
  busy,
  error,
  onUse,
  onNotNow,
}: {
  found: string[];
  busy?: boolean;
  error?: string | null;
  onUse: () => void;
  onNotNow: () => void;
}) {
  const [asking, setAsking] = useState(false);
  if (found.length === 0) return null;
  return (
    <div data-testid="docker-offer" className="mb-2 flex flex-col gap-2 rounded-card border border-[var(--border)] bg-[var(--surface)] p-3">
      <p className="flex items-start gap-2 text-sm text-[var(--text)]">
        <Container className={cn("mt-0.5 h-4 w-4 shrink-0", muted)} aria-hidden />
        {offerWords(found)}
      </p>
      {asking ? (
        <DockerChange to busy={busy} error={error} onConfirm={onUse} onCancel={() => setAsking(false)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primary} disabled={busy} onClick={() => setAsking(true)} data-testid="docker-offer-use">
            Use Docker
          </button>
          <button type="button" className={plain} disabled={busy} onClick={onNotNow} data-testid="docker-offer-no">
            Not now
          </button>
        </div>
      )}
      {error && !asking && (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {error}
        </p>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ on the new-project page

/**
 * The switch while a project is being made, under the folder: the offer when
 * the chosen folder has Docker files ("Use Docker" only sets the switch; the
 * project is made with it by the owner's own "Create project"), what it means
 * while it is on, and whether the chosen computer can do it.
 */
export function NewProjectDocker({
  computer,
  folderId,
  found,
  uses,
  onChange,
}: {
  computer: Pick<Computer, "name" | "docker"> | null;
  /** The chosen folder (null: none yet). */
  folderId: string | null;
  /** Docker files at the top of that folder. */
  found: string[];
  uses: boolean;
  onChange: (uses: boolean) => void;
}) {
  const hint = dockerHint(computer);
  // "Not now" is remembered for the folder it was said about.
  const [notNow, setNotNow] = useState<string | null>(null);
  const on = uses && !hint.blocks;
  const offer = !!folderId && found.length > 0 && !on && !hint.blocks && notNow !== folderId;
  return (
    <div className="mt-3 flex flex-col gap-2" data-testid="new-docker">
      {offer && (
        <div data-testid="docker-offer" className="flex flex-col gap-2 rounded-card border border-[var(--border)] bg-[var(--surface)] p-3">
          <p className="flex items-start gap-2 text-sm text-[var(--text)]">
            <Container className={cn("mt-0.5 h-4 w-4 shrink-0", muted)} aria-hidden />
            {offerWords(found)}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primary} onClick={() => onChange(true)} data-testid="docker-offer-use">
              Use Docker
            </button>
            <button type="button" className={plain} onClick={() => setNotNow(folderId)} data-testid="docker-offer-no">
              Not now
            </button>
          </div>
        </div>
      )}
      <label className={cn("flex items-start gap-2 text-sm text-[var(--text)]", hint.blocks && "opacity-70")}>
        <input type="checkbox" data-testid="docker-switch" className="mt-1 h-4 w-4 accent-[#D97757]" checked={on} disabled={hint.blocks} onChange={(e) => onChange(e.target.checked)} />
        <span>{DOCKER_LABEL}</span>
      </label>
      <DockerAvailability computer={computer} quietWhenAvailable />
      {on ? <DockerTradeoff /> : !hint.blocks && <p className={cn("text-xs", muted)}>For a project that needs docker compose, a database or several services. You can change this later.</p>}
    </div>
  );
}

// ------------------------------------------------------------------ after a failure that says this computer can't

/** Beside a failure that says Docker can't be used on this computer: make it an ordinary project (asked first). */
export function TurnOffDocker({ busy, error, onConfirm }: { busy?: boolean; error?: string | null; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="mt-2 flex flex-col gap-2" data-testid="docker-off">
      {asking ? (
        <DockerChange to={false} busy={busy} error={error} onConfirm={onConfirm} onCancel={() => setAsking(false)} />
      ) : (
        <>
          <p className="text-xs text-[var(--text)]">Projects that don't use Docker still work on this computer.</p>
          <div>
            <button type="button" className={plain} disabled={busy} onClick={() => setAsking(true)} data-testid="docker-off-button">
              Turn off Docker for this project
            </button>
          </div>
        </>
      )}
    </div>
  );
}
