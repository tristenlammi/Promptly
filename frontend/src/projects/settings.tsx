import { useEffect, useState, type ReactNode } from "react";

import type { AvailableModel } from "@/api/types";
import type { CheckSuggestion, Project } from "@/api/projects";
import { Button } from "@/components/shared/Button";
import { cn } from "@/utils/cn";

import { FolderWhere } from "./chatParts";
import { DockerSetting } from "./docker";
import { awayFor } from "./workWords";

/**
 * A project's settings, in one place and out of the way of the conversation:
 * which model (or crew) works on it, how Promptly checks the work, what
 * happens to a decision nobody answers, and the computer it lives on.
 * Nothing is fetched here: ``ProjectPage`` hands in what to show and what to
 * call.
 */

const field =
  "h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-[16px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none md:text-sm";
const muted = "text-[var(--text-muted)]";
const heading = "text-sm font-semibold text-[var(--text)]";
const link = "text-xs font-medium text-[var(--accent-text,var(--accent))] hover:underline disabled:opacity-50";

/** Minutes after which the computer being away is worth saying loudly (a day). */
export const AWAY_LONG_MINUTES = 24 * 60;

/** Whether "Move to another computer" should be put in front of the owner: only when it is really needed. */
export function needsMove(project: Pick<Project, "computer">, online: boolean, awaySince: string | null | undefined, now: number = Date.now()): "removed" | "long_away" | null {
  if (!project.computer) return "removed";
  if (online) return null;
  const away = awayFor(awaySince ?? project.computer.last_seen_at ?? null, now);
  return away && away.minutes >= AWAY_LONG_MINUTES ? "long_away" : null;
}

/** The one quiet line under the message box. */
export function setupLine(who: string, checks: number, once: boolean): string {
  const check = once ? "a different check for the next request" : checks > 1 ? `${checks} checks after each request` : checks === 1 ? "checked after each request" : "work is not checked yet: add a check";
  return `${who} · ${check}`;
}

export function ProjectSettings({
  project,
  hasCrew,
  crewWords,
  models,
  anyCustom,
  busy,
  online,
  awaySince,
  suggestions,
  saving,
  once,
  onModel,
  onCrew,
  onChecks,
  onNoSuggestions,
  onOnce,
  onDefaultMinutes,
  onSpeed,
  onMove,
  dockerSaving = false,
  dockerError = null,
  onDocker,
  services,
}: {
  /** "This project uses Docker" is being saved; the server's sentence if it refused; and the change itself (after the owner's yes). */
  dockerSaving?: boolean;
  dockerError?: string | null;
  onDocker?: (uses: boolean) => void;
  /** A Docker project's services (``ServicesList``), drawn by the caller: it asks the computer itself. */
  services?: ReactNode;
  project: Project;
  hasCrew: boolean;
  /** "Crew: Opus plans, 2 builders…" */
  crewWords: string;
  models: AvailableModel[];
  /** The person has custom models (which can't work in a project). */
  anyCustom: boolean;
  /** Work is going: the model and the crew can't be changed now. */
  busy: boolean;
  online: boolean;
  awaySince: string | null;
  suggestions: CheckSuggestion[];
  saving: boolean;
  /** A check for the next request only (null: none). */
  once: string | null;
  onModel: (key: string) => void;
  onCrew: () => void;
  onChecks: (commands: string[]) => void;
  onNoSuggestions: () => void;
  onOnce: (command: string | null) => void;
  onDefaultMinutes: (minutes: number) => void;
  /** Fastest host (true) or cheapest (false). Not drawn when left out. */
  onSpeed?: (fast: boolean) => void;
  onMove: () => void;
}) {
  const checks = project.check_commands ?? (project.check_command ? [project.check_command] : []);
  const [typed, setTyped] = useState(checks.join("\n"));
  useEffect(() => setTyped(checks.join("\n")), [checks.join("\n")]); // eslint-disable-line react-hooks/exhaustive-deps
  const lines = typed.split("\n").map((c) => c.trim()).filter(Boolean);
  const minutes = project.decision_default_minutes ?? null;
  const [mins, setMins] = useState(String(minutes ?? 30));
  const modelKey = project.model ? `${project.model.provider_id}|${project.model.model_id}` : "";
  const move = needsMove(project, online, awaySince);
  const [advanced, setAdvanced] = useState(false);
  const minsOk = /^\d{1,5}$/.test(mins.trim()) && Number(mins) >= 1 && Number(mins) <= 10080;

  return (
    <div className="flex flex-col gap-6" data-testid="project-settings">
      {/* ---- who does the work */}
      <section aria-labelledby="set-model">
        <h3 id="set-model" className={heading}>
          Who does the work
        </h3>
        {hasCrew ? (
          <p className="mt-1 text-sm text-[var(--text)]" data-testid="settings-crew">
            {crewWords}
          </p>
        ) : (
          <>
            <label htmlFor="proj-model" className="sr-only">
              Model
            </label>
            <select id="proj-model" value={modelKey} onChange={(e) => e.target.value && onModel(e.target.value)} className={cn(field, "mt-2")} disabled={busy}>
              <option value="">Choose a model</option>
              {models.map((m) => (
                <option key={`${m.provider_id}|${m.model_id}`} value={`${m.provider_id}|${m.model_id}`}>
                  {m.display_name} ({m.provider_name})
                </option>
              ))}
            </select>
            <p className={cn("mt-1 text-xs", muted)}>
              One model does everything. Only models you may use are listed{anyCustom ? "; your custom models aren't, because they can't work in a project yet" : ""}.
            </p>
          </>
        )}
        <button type="button" onClick={onCrew} disabled={busy} data-testid="open-crew" className={cn(link, "mt-1.5")}>
          {hasCrew ? "Change the crew" : "Work with a crew of several models instead"}
        </button>
        {busy && <p className={cn("mt-1 text-xs", muted)}>This can be changed once the work that is going has finished.</p>}
        {onSpeed && (
          <fieldset className="mt-3" data-testid="set-speed">
            <legend className="text-xs font-medium text-[var(--text)]">When a model can be served from more than one place</legend>
            {(
              [
                [true, "Fastest", "Work finishes sooner. Small jobs can cost a cent or two more."],
                [false, "Cheapest", "The lowest price. The same work can take several times as long."],
              ] as const
            ).map(([fast, label, hint]) => (
              <label key={label} className="mt-1.5 flex items-start gap-2 text-sm text-[var(--text)]">
                <input type="radio" name="proj-speed" className="mt-1 h-4 w-4 accent-[#D97757]" checked={(project.prefer_speed !== false) === fast} disabled={saving} onChange={() => onSpeed(fast)} />
                <span>
                  {label}
                  <span className={cn("block text-xs", muted)}>{hint}</span>
                </span>
              </label>
            ))}
            <p className={cn("mt-1 text-xs", muted)}>Only matters for providers that pick between hosts, like OpenRouter. Used from the next request.</p>
          </fieldset>
        )}
      </section>

      {/* ---- how the work is checked */}
      <section aria-labelledby="set-check">
        <h3 id="set-check" className={heading}>
          How Promptly checks the work
        </h3>
        <p className={cn("mt-1 text-sm", muted)}>
          After each request, Promptly runs these commands itself, for example your tests. If they all pass, the work is marked "checked". With none, work is marked
          "not checked".
        </p>
        {checks.length === 0 && suggestions.length > 0 && project.suggest_checks !== false && (
          <div className="mt-2" data-testid="check-suggestions">
            <p className="text-xs font-medium text-[var(--text)]">Found in this project. Tap one to use it:</p>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {suggestions.map((s) => (
                <button
                  key={s.command}
                  type="button"
                  disabled={saving}
                  title={s.why}
                  onClick={() => onChecks([s.command])}
                  className="min-h-[36px] rounded-full border border-[var(--accent)] px-3 font-mono text-[13px] text-[var(--text)] hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50"
                >
                  {s.command}
                </button>
              ))}
              <button type="button" disabled={saving} onClick={onNoSuggestions} className={cn("min-h-[36px] px-2 text-xs font-medium hover:underline", muted)}>
                Not now
              </button>
            </div>
          </div>
        )}
        <label htmlFor="proj-check" className="mt-3 block text-xs font-medium text-[var(--text)]">
          Commands to run
        </label>
        <textarea
          id="proj-check"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onBlur={() => lines.join("\n") !== checks.join("\n") && onChecks(lines.slice(0, 5))}
          rows={Math.min(5, Math.max(2, typed.split("\n").length))}
          placeholder="npm test"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          className={cn(field, "mt-1 h-auto resize-none py-2 font-mono")}
        />
        <p className={cn("mt-1 text-xs", muted)}>One per line, up to 5. They run in order, and all must pass.</p>
        {!busy &&
          (once === null ? (
            <button type="button" onClick={() => onOnce("")} className={cn(link, "mt-1.5")}>
              Use a different check for the next request only
            </button>
          ) : (
            <div className="mt-2" data-testid="check-once">
              <label htmlFor="proj-check-once" className="mb-1 block text-xs font-medium text-[var(--text)]">
                For the next request only
              </label>
              <div className="flex items-center gap-2">
                <input id="proj-check-once" value={once} onChange={(e) => onOnce(e.target.value)} placeholder={checks[0] ?? "npm test"} autoComplete="off" autoCapitalize="off" spellCheck={false} className={cn(field, "font-mono")} />
                <button type="button" onClick={() => onOnce(null)} className={cn("shrink-0 text-xs font-medium hover:underline", muted)}>
                  Cancel
                </button>
              </div>
              <p className={cn("mt-1 text-xs", muted)}>Promptly runs this instead after the next request. The commands above stay as they are.</p>
            </div>
          ))}
      </section>

      {/* ---- decisions nobody answers */}
      <section aria-labelledby="set-decisions">
        <h3 id="set-decisions" className={heading}>
          When the AI asks you to decide
        </h3>
        <p className={cn("mt-1 text-sm", muted)}>
          The AI stops and asks when something is your call. Work that waits for your answer isn't started until you give it; the rest carries on.
        </p>
        <label className="mt-2 flex items-start gap-2 text-sm text-[var(--text)]">
          <input
            type="checkbox"
            data-testid="default-on"
            className="mt-1 h-4 w-4 accent-[#D97757]"
            checked={minutes !== null}
            disabled={saving}
            onChange={(e) => onDefaultMinutes(e.target.checked ? (minsOk ? Number(mins) : 30) : 0)}
          />
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            If I don't answer in
            <input
              aria-label="Minutes to wait for my answer"
              data-testid="default-minutes"
              inputMode="numeric"
              value={mins}
              onChange={(e) => setMins(e.target.value)}
              onBlur={() => minutes !== null && minsOk && Number(mins) !== minutes && onDefaultMinutes(Number(mins))}
              className="h-8 w-16 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-center text-[16px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none md:text-sm"
            />
            minutes, go with the recommended option.
          </span>
        </label>
        <p className={cn("mt-1 text-xs", muted)}>
          Off unless you turn it on. Only for decisions that have a recommended option. One taken this way is marked "chosen for you", and you can change it afterwards.
        </p>
      </section>

      {/* ---- Docker: the kind of sandbox */}
      {onDocker && (
        <section aria-labelledby="set-docker" data-testid="setup-docker">
          <h3 id="set-docker" className={heading}>
            Docker
          </h3>
          <div className="mt-2">
            <DockerSetting project={project} busy={busy} saving={dockerSaving} error={dockerError} onChange={onDocker} />
          </div>
          {project.uses_docker === true && services && <div className="mt-3">{services}</div>}
        </section>
      )}

      {/* ---- where it lives */}
      <section aria-labelledby="set-computer" data-testid="setup-computer">
        <h3 id="set-computer" className={heading}>
          Computer
        </h3>
        <FolderWhere className="mt-1.5" path={project.folder.path} name={project.folder.name} computer={project.computer?.name ?? null} away={!!project.computer && !online} />
        <p className={cn("mt-1 text-xs", muted)}>The AI works in this folder and nowhere else on that computer.</p>
        {move ? (
          <div role="status" data-testid="move-needed" className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-card border border-[var(--warning-border)] bg-[var(--warning-bg)] p-3">
            <p className="min-w-0 text-sm text-[var(--text)]">
              {move === "removed"
                ? "This project's computer was removed, so nothing can be done in its folder. If the folder is on another of your computers, move the project there."
                : "This project's computer has been away for more than a day. If the folder is on another of your computers now, you can move the project there."}
            </p>
            <Button size="sm" onClick={onMove} data-testid="open-move">
              Move to another computer
            </Button>
          </div>
        ) : (
          <>
            <button type="button" onClick={() => setAdvanced(!advanced)} aria-expanded={advanced} data-testid="advanced" className={cn(link, "mt-2")}>
              {advanced ? "Hide advanced" : "Advanced"}
            </button>
            {advanced && (
              <div className="mt-1.5">
                <p className={cn("text-xs", muted)}>Only if that computer is gone for good, or the folder is on another of your computers now.</p>
                <button type="button" onClick={onMove} data-testid="open-move" className={cn(link, "mt-1")}>
                  Move to another computer
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
