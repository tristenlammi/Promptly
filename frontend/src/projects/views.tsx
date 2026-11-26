import { FolderGit2, FolderOpen, Laptop, Plus, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import type { BudgetFloor, Computer, ConnectRequest, Folder, KnownFolder, Project } from "@/api/projects";
import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { EmptyState } from "@/components/shared/EmptyState";
import { cn } from "@/utils/cn";

import { middle } from "./chatParts";
import { waitingWords } from "./decisions";
import { dockerHint, NewProjectDocker } from "./docker";
import { codeIsWhole, computerLine, dollarsToMicros, MAX_BUDGET_DOLLARS, money, platformName, spendLine, spendPercent } from "./words";

/**
 * What the Projects pages draw, with nothing fetched in here: each piece
 * takes what to show and what to call. ``ProjectsApp`` does the fetching.
 */

const field =
  "h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-[16px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/30";
const label = "mb-1.5 block text-sm font-medium text-[var(--text)]";
const hint = "mt-1.5 text-xs text-[var(--text-muted)]";

function Dot({ on }: { on: boolean }) {
  return <span aria-hidden className={cn("inline-block h-2 w-2 shrink-0 rounded-full", on ? "bg-[var(--success)]" : "bg-[var(--text-muted)]/50")} />;
}

export function NotAvailable() {
  return (
    <EmptyState
      icon={<FolderGit2 className="h-5 w-5" />}
      title="Projects isn't available"
      description="It is for admin accounts only for now, and an admin has to turn it on first (Admin → Projects)."
    />
  );
}

// ------------------------------------------------------------------ the list

export function ProjectList({
  projects,
  computers,
  onNew,
  onConnect,
  onRemove,
}: {
  projects: Project[];
  computers: Computer[];
  onNew: () => void;
  onConnect: () => void;
  onRemove: (p: Project) => void;
}) {
  if (projects.length === 0) {
    return computers.length === 0 ? (
      <EmptyState
        icon={<Laptop className="h-5 w-5" />}
        title="No projects yet"
        description="A project is one folder on one of your own computers that Promptly's AI can work in. Start by connecting the computer the folder is on."
        action={
          <Button variant="primary" onClick={onConnect}>
            Connect this computer
          </Button>
        }
      />
    ) : (
      <EmptyState
        icon={<FolderOpen className="h-5 w-5" />}
        title="No projects yet"
        description="Choose a folder on a connected computer and give it a budget."
        action={
          <Button variant="primary" onClick={onNew} leftIcon={<Plus className="h-4 w-4" />}>
            New project
          </Button>
        }
      />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-3">
        {projects.map((p) => (
          <li key={p.id} className="rounded-card border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="truncate text-base font-semibold text-[var(--text)]">
                  <Link to={`/projects/p/${p.id}`} className="hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
                    {p.name}
                  </Link>
                  {(p.open_decisions ?? 0) > 0 && (
                    // The AI is waiting on the owner: said on the project itself, so it is seen from the list.
                    <Link
                      to={`/projects/p/${p.id}`}
                      data-testid="decision-badge"
                      className="ml-2 inline-flex items-center rounded-full px-2 py-0.5 align-middle text-xs font-semibold text-white hover:opacity-90"
                      style={{ backgroundColor: "#D97757" }}
                    >
                      {waitingWords(p.open_decisions ?? 0)}
                    </Link>
                  )}
                </h2>
                <p className="mt-0.5 flex items-center gap-1.5 truncate text-sm text-[var(--text-muted)]" title={p.folder.path ?? p.folder.name}>
                  <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden /> <span className={p.folder.path ? "truncate font-mono text-[12.5px]" : "truncate"}>{p.folder.path ? middle(p.folder.path, 64) : p.folder.name}</span>
                </p>
                <p className="mt-0.5 flex items-center gap-1.5 truncate text-sm text-[var(--text-muted)]">
                  <Dot on={p.computer?.online === true} /> {computerLine(p.computer)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onRemove(p)}
                aria-label={`Delete ${p.name}`}
                title="Delete this project"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3">
              <div
                role="progressbar"
                aria-label="Budget used"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={spendPercent(p)}
                className="h-1.5 overflow-hidden rounded-full bg-[var(--hover)]"
              >
                <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${spendPercent(p)}%` }} />
              </div>
              <p className="mt-1.5 text-xs text-[var(--text-muted)]">{spendLine(p)}</p>
            </div>
            <div className="mt-3">
              <Link
                to={`/projects/p/${p.id}`}
                className="inline-flex h-9 items-center rounded-lg bg-[var(--accent-strong)] px-4 text-sm font-medium text-white hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                Open
              </Link>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ------------------------------------------------------------------ computers

export function ComputerList({ computers, onRemove }: { computers: Computer[]; onRemove: (c: Computer) => void }) {
  if (computers.length === 0) return <p className="text-sm text-[var(--text-muted)]">No computers are connected.</p>;
  return (
    <ul className="divide-y divide-[var(--border)] rounded-card border border-[var(--border)] bg-[var(--surface)]">
      {computers.map((c) => (
        <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="flex items-center gap-2 truncate text-sm font-medium text-[var(--text)]">
              <Dot on={c.online} /> {c.name}
            </p>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              {platformName(c.platform)} · {c.online ? "connected" : "not connected"}
            </p>
          </div>
          <Button size="sm" onClick={() => onRemove(c)}>
            Remove
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** Typing the code a computer is showing, seeing what is asking, and saying yes or no. */
export function ConnectForm({
  code,
  onCode,
  found,
  busy,
  error,
  onLookUp,
  onAllow,
  onRefuse,
}: {
  code: string;
  onCode: (typed: string) => void;
  found: ConnectRequest | null;
  busy: boolean;
  error: string | null;
  onLookUp: () => void;
  onAllow: () => void;
  onRefuse: () => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <ol className="list-decimal space-y-1 pl-5 text-sm text-[var(--text-muted)]">
        <li>On the computer you want to use, open Promptly Desktop and choose to connect it to Projects.</li>
        <li>It shows a code of eight letters and numbers. Type it here.</li>
        <li>Check the name is that computer's, then allow it.</li>
      </ol>
      {!found && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (codeIsWhole(code) && !busy) onLookUp();
          }}
        >
          <div>
            <label htmlFor="proj-code" className={label}>
              Code from the computer
            </label>
            <input
              id="proj-code"
              value={code}
              onChange={(e) => onCode(e.target.value)}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="ABCD-EFGH"
              className={cn(field, "max-w-[14rem] font-mono tracking-widest")}
            />
          </div>
          <div>
            <Button type="submit" variant="primary" disabled={!codeIsWhole(code)} loading={busy}>
              Continue
            </Button>
          </div>
        </form>
      )}
      {found && (
        <div className="flex flex-col gap-3 rounded-card border border-[var(--border)] bg-[var(--surface)] p-4">
          <p className="text-sm text-[var(--text)]">
            <span className="font-semibold">{found.name}</span> ({platformName(found.platform)}) is asking to be connected to your account.
          </p>
          {found.again && (
            <p className="text-sm text-[var(--text)]" data-testid="connect-again">
              {found.again.removed
                ? `You connected this computer before, as ${found.again.name}, and removed it. Allowing it connects it again as the same computer.`
                : `This is ${found.again.name}, which is already one of your computers. Allowing it connects it again as the same computer, and its projects carry on.`}
            </p>
          )}
          <p className="text-sm text-[var(--text-muted)]">
            Allow it only if that computer is yours and is showing this code right now. Once connected, Promptly's AI can work in the folders you choose
            on it, and only in those.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={onAllow} loading={busy}>
              Allow this computer
            </Button>
            <Button onClick={onRefuse} disabled={busy}>
              Don't allow
            </Button>
          </div>
        </div>
      )}
      {error && <Callout>{error}</Callout>}
    </div>
  );
}

// ------------------------------------------------------------------ a new project

export interface NewProjectDraft {
  computerId: string;
  folder: Folder | null;
  name: string;
  budget: string;
  /** ``provider|model``, or "" to choose later. */
  model?: string;
  /** "This project uses Docker". */
  usesDocker?: boolean;
}

/** Whether the project being made is to be a Docker project: the switch is on and its computer doesn't say it can't. */
export function draftUsesDocker(draft: NewProjectDraft, computers: Computer[]): boolean {
  return draft.usesDocker === true && !dockerHint(computers.find((c) => c.id === draft.computerId)).blocks;
}

/** A model that can be chosen for a project. */
export interface ModelOption {
  key: string;
  label: string;
}

/**
 * Choosing the folder: the window opens on the computer itself, and a folder
 * chosen there earlier can be used straight away. While the window is open
 * this says so, for as long as it takes, with a way to stop waiting.
 */
export function FolderChooser({
  computerName,
  online,
  folder,
  waiting,
  starting = false,
  minutes = 0,
  known = [],
  onPick,
  onCancel,
  onUse,
}: {
  computerName: string | null;
  online: boolean;
  folder: Folder | null;
  /** The folder window is open on the computer. */
  waiting: boolean;
  starting?: boolean;
  /** How long it has been open. */
  minutes?: number;
  /** Folders already chosen on that computer. */
  known?: KnownFolder[];
  onPick: () => void;
  onCancel?: () => void;
  onUse?: (folder: Folder) => void;
}) {
  const where = computerName ?? "that computer";
  const others = known.filter((f) => f.id !== folder?.id);
  return (
    <div data-testid="folder-chooser">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={onPick} loading={starting} disabled={!online || waiting} leftIcon={<FolderOpen className="h-4 w-4" />}>
          {folder ? "Choose a different folder" : "Choose folder"}
        </Button>
        {folder && (
          <span className="min-w-0" title={folder.path ?? folder.name}>
            <span className="block text-sm font-medium text-[var(--text)]">{folder.name}</span>
            {folder.path && <span className="block truncate font-mono text-xs font-normal text-[var(--text-muted)]" data-testid="picked-path">{middle(folder.path, 64)}</span>}
          </span>
        )}
      </div>
      {waiting ? (
        <div role="status" data-testid="pick-waiting" className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-card border border-[var(--border)] bg-[var(--hover)] px-3 py-2">
          <p className="min-w-0 text-sm text-[var(--text)]">
            {minutes >= 1 ? `Still waiting (${minutes} minute${minutes === 1 ? "" : "s"}). The window is open on ${where}.` : `A window has opened on ${where}.`} Choose the folder there.
            This page picks it up by itself, however long it takes (up to 15 minutes).
          </p>
          {onCancel && (
            <Button type="button" size="sm" onClick={onCancel}>
              Stop waiting
            </Button>
          )}
        </div>
      ) : (
        <p className={hint}>The folder is chosen on the computer itself. The AI can work in that folder and nowhere else on the computer.</p>
      )}
      {online && onUse && others.length > 0 && (
        <div className="mt-3" data-testid="known-folders">
          <p className="text-xs font-medium text-[var(--text)]">Or use a folder already chosen on {where}:</p>
          <ul className="mt-1.5 flex flex-col gap-1">
            {others.map((f) => (
              <li key={f.id}>
                <button
                  type="button"
                  disabled={!!f.project}
                  onClick={() => onUse({ id: f.id, name: f.name, git: f.git, path: f.path })}
                  title={f.path ?? f.name}
                  className="flex min-h-[40px] w-full items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-left text-sm text-[var(--text)] hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-[var(--surface)]"
                >
                  <FolderOpen className="h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{f.name}</span>
                    {f.path && <span className="block truncate font-mono text-xs text-[var(--text-muted)]" data-testid="known-path">{middle(f.path, 64)}</span>}
                  </span>
                  {f.project && <span className="shrink-0 text-xs text-[var(--text-muted)]">already the project {f.project.name}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Why the project can't be made yet, or null when it can. */
export function whatIsMissing(draft: NewProjectDraft, computers: Computer[], floor?: BudgetFloor | null): string | null {
  const computer = computers.find((c) => c.id === draft.computerId);
  if (!computer) return "Choose a computer.";
  if (!computer.online) return "That computer isn't connected right now.";
  if (!draft.folder) return "Choose the folder on that computer.";
  if (!draft.name.trim()) return "Give the project a name.";
  if (!draft.budget.trim()) return "Set a budget.";
  const micros = dollarsToMicros(draft.budget);
  if (micros === null) return `The budget is an amount in dollars, up to $${MAX_BUDGET_DOLLARS.toLocaleString("en-US")}.`;
  if (floor && micros < floor.min_micros) return `The budget needs to be at least ${money(floor.min_micros)}.`;
  return null;
}

/** Said under a model list that leaves custom models out. */
export const NO_CUSTOM_MODELS = "Custom models aren't listed: they can't work in a project. Choose a plain model.";

export function NewProjectForm({
  computers,
  draft,
  onChange,
  picking,
  saving,
  error,
  onPick,
  onCreate,
  onConnect,
  models = [],
  hasCustomModels = false,
  floor = null,
  pickStarting = false,
  pickMinutes = 0,
  knownFolders = [],
  onCancelPick,
  onUseFolder,
  dockerFiles = [],
}: {
  /** Docker files at the top of the chosen folder (asked of its computer once the folder is chosen). */
  dockerFiles?: string[];
  /** The request to open the folder window is on its way. */
  pickStarting?: boolean;
  /** How long the folder window has been open on the computer. */
  pickMinutes?: number;
  /** Folders already chosen on the computer, to use without the window. */
  knownFolders?: KnownFolder[];
  onCancelPick?: () => void;
  onUseFolder?: (folder: Folder) => void;
  /** Models this person may use in a project (plain ones only). */
  models?: ModelOption[];
  hasCustomModels?: boolean;
  /** The smallest budget for the chosen model, and why. */
  floor?: BudgetFloor | null;
  computers: Computer[];
  draft: NewProjectDraft;
  onChange: (next: Partial<NewProjectDraft>) => void;
  picking: boolean;
  saving: boolean;
  error: string | null;
  onPick: () => void;
  onCreate: () => void;
  onConnect: () => void;
}) {
  if (computers.length === 0) {
    return (
      <EmptyState
        icon={<Laptop className="h-5 w-5" />}
        title="Connect a computer first"
        description="A project lives in a folder on one of your own computers."
        action={
          <Button variant="primary" onClick={onConnect}>
            Connect this computer
          </Button>
        }
      />
    );
  }
  const computer = computers.find((c) => c.id === draft.computerId) ?? null;
  const missing = whatIsMissing(draft, computers, floor);
  const step = (n: number, title: string, children: ReactNode) => (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold text-[var(--text)]">
        {n}. {title}
      </h2>
      {children}
    </section>
  );
  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (!missing && !saving) onCreate();
      }}
    >
      {step(
        1,
        "Which computer",
        <div>
          <label htmlFor="proj-computer" className="sr-only">
            Computer
          </label>
          <select id="proj-computer" value={draft.computerId} onChange={(e) => onChange({ computerId: e.target.value, folder: null, usesDocker: false })} className={field}>
            {computers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.online ? "connected" : "not connected"})
              </option>
            ))}
          </select>
          {computer && !computer.online && <p className={hint}>Open Promptly Desktop on {computer.name}, then come back.</p>}
        </div>
      )}
      {step(
        2,
        "Which folder",
        <div>
          <FolderChooser
            computerName={computer?.name ?? null}
            online={computer?.online === true}
            folder={draft.folder}
            waiting={picking}
            starting={pickStarting}
            minutes={pickMinutes}
            known={knownFolders}
            onPick={onPick}
            onCancel={onCancelPick}
            onUse={onUseFolder}
          />
          {/* The kind of sandbox: asked here because it is about this folder. Never switched on without the owner. */}
          <NewProjectDocker computer={computer} folderId={draft.folder?.id ?? null} found={dockerFiles} uses={draft.usesDocker === true} onChange={(usesDocker) => onChange({ usesDocker })} />
        </div>
      )}
      {step(
        3,
        "Name",
        <div>
          <label htmlFor="proj-name" className="sr-only">
            Project name
          </label>
          <input id="proj-name" value={draft.name} onChange={(e) => onChange({ name: e.target.value.slice(0, 120) })} autoComplete="off" placeholder="Shop website" className={field} />
        </div>
      )}
      {step(
        4,
        "Model",
        <div>
          <label htmlFor="proj-new-model" className="sr-only">
            Model
          </label>
          <select id="proj-new-model" value={draft.model ?? ""} onChange={(e) => onChange({ model: e.target.value })} className={field}>
            <option value="">Choose later</option>
            {models.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </select>
          <p className={hint}>
            The AI model that does the work. You can change it later. {hasCustomModels ? NO_CUSTOM_MODELS : ""}
          </p>
        </div>
      )}
      {step(
        5,
        "Budget",
        <div>
          <label htmlFor="proj-budget" className="sr-only">
            Budget in US dollars
          </label>
          <div className="relative max-w-[12rem]">
            <span aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]">
              $
            </span>
            <input
              id="proj-budget"
              value={draft.budget}
              onChange={(e) => onChange({ budget: e.target.value })}
              inputMode="decimal"
              autoComplete="off"
              required
              aria-required="true"
              placeholder="5.00"
              className={cn(field, "pl-7")}
            />
          </div>
          <p className={hint}>
            Needed. The most this project may spend on AI, in US dollars. Work stops when it is reached, and you can raise it later.
          </p>
          {floor && (
            <p className={hint} data-testid="budget-floor">
              {floor.why}
            </p>
          )}
        </div>
      )}
      {error && <Callout>{error}</Callout>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={missing !== null} loading={saving}>
          Create project
        </Button>
        {missing && <span className="text-sm text-[var(--text-muted)]">{missing}</span>}
      </div>
    </form>
  );
}
