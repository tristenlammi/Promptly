import { ChevronRight, Monitor, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { cn } from "@/utils/cn";

import { iconOf, useFar, type Computer } from "./far";
import { ProjectsBar } from "./ProjectsBar";
import { rowsOf, type Project, type Row, type Tone } from "./standing";
import { ago, since } from "./words";

const FOLDS = "promptly.projects.folds";
const asleep = (c: Computer) => c.standing === "off" || c.standing === "shut";
/** A computer that is off is folded of its own accord, whatever was chosen while it was on. */
const foldKey = (c: Computer) => (asleep(c) ? `${c.id}:off` : c.id);
const ring = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]";

function useFolds(): [Record<string, boolean>, (key: string, folded: boolean) => void] {
  const [folds, setFolds] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(FOLDS) ?? "{}") as Record<string, boolean>;
    } catch {
      return {};
    }
  });
  const fold = (key: string, folded: boolean) => {
    const next = { ...folds, [key]: folded };
    setFolds(next);
    try {
      localStorage.setItem(FOLDS, JSON.stringify(next));
    } catch {
      /* a private window: folded for now */
    }
  };
  return [folds, fold];
}

/** Every computer's projects under its name. With only one computer that is on, its name is left out. */
export function ProjectList({ computers, at, bar = false, onOpen, onLetIn }: { /** With the bar of a phone app under it, which has the search. */ bar?: boolean; computers: Computer[]; at: { computer: string; project: string | null } | null; onOpen: (computer: string, row: Row) => void; onLetIn: (computer: string) => void }) {
  const [query, setQuery] = useState("");
  const list = useRef<HTMLElement>(null);
  const [folds, fold] = useFolds();
  const looking = query.trim() !== "";
  const groups = useMemo(() => computers.map((c) => ({ c, rows: rowsOf(c.projects, Object.values(c.threads), c.arranged, query) })).filter((g) => !looking || g.rows.length > 0), [computers, query, looking]);
  const named = computers.length > 1 || computers.some((c) => c.standing !== "on" && c.standing !== "connecting");
  // "5m" grows old by itself.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const search = (
    <>
      <Search className="h-4 w-4 shrink-0" aria-hidden />
      <input
        type="text"
        inputMode="search"
        enterKeyHint="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search projects"
        aria-label="Search projects"
        className="min-w-0 flex-1 bg-transparent text-base text-[var(--text)] outline-none placeholder:text-[var(--text-muted)] md:text-sm"
      />
      {looking ? (
        <button type="button" aria-label="Clear the search" onClick={() => setQuery("")} className={cn("-mr-1 rounded-full p-1", ring)}>
          <X className="h-4 w-4" />
        </button>
      ) : null}
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {bar ? null : (
        <div className="shrink-0 px-3 pb-2 pt-1">
          <label className="flex h-10 items-center gap-2 rounded-xl bg-[var(--hover)] px-3 text-[var(--text-muted)] focus-within:ring-2 focus-within:ring-[var(--ring)]">{search}</label>
        </div>
      )}
      <nav ref={list} aria-label="Projects" className={cn("promptly-scroll min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-2", bar ? "pb-24" : "pb-4")}>
        {groups.length === 0 && looking ? <p className="px-3 py-6 text-center text-sm text-[var(--text-muted)]">No project matches “{query.trim()}”.</p> : null}
        {groups.map(({ c, rows }) => {
          const folded = named && !looking && (folds[foldKey(c)] ?? asleep(c));
          return (
            <section key={c.id} aria-label={c.name}>
              {named ? <Heading c={c} folded={folded} waiting={rows.filter((r) => r.tone === "waiting").length} onClick={() => (c.standing === "new" ? onLetIn(c.id) : fold(foldKey(c), !folded))} /> : null}
              <div className={cn("grid transition-[grid-template-rows] duration-[var(--motion-base)] ease-out", folded ? "grid-rows-[0fr]" : "grid-rows-[1fr]")}>
                <ul className={cn("min-h-0 overflow-hidden", asleep(c) && "opacity-60")} {...(folded ? { inert: "" } : {})}>
                  {rows.map((r) => (
                    <li key={r.project.id}>
                      <ProjectRow row={r} computer={c.id} now={now} active={at?.computer === c.id && at.project === r.project.id} onClick={() => onOpen(c.id, r)} />
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          );
        })}
      </nav>
      {bar ? (
        <ProjectsBar onTop={() => list.current?.scrollTo({ top: 0, behavior: "smooth" })}>
          <label className="dock-ask">{search}</label>
        </ProjectsBar>
      ) : null}
    </div>
  );
}

function Heading({ c, folded, waiting, onClick }: { c: Computer; folded: boolean; waiting: number; onClick: () => void }) {
  const isNew = c.standing === "new";
  const asking = useFar((s) => !!s.knock?.code && s.knock.computer === c.id);
  const says = c.standing === "off" ? `Off${since(c.since)}` : c.standing === "shut" ? "Not shared" : c.standing === "connecting" ? "Connecting…" : c.standing === "trouble" ? "Can't be opened" : null;
  return (
    <button type="button" aria-expanded={isNew ? undefined : !folded} onClick={onClick} className={cn("flex h-10 w-full items-center gap-2 rounded-lg px-2 text-left text-sm font-semibold text-[var(--text-muted)] hover:bg-[var(--hover)]", ring)}>
      <Monitor className="h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">{c.name}</span>
      {isNew ? null : <ChevronRight className={cn("h-3.5 w-3.5 shrink-0 transition-transform duration-[var(--motion-base)]", !folded && "rotate-90")} aria-hidden />}
      <span className="flex-1" />
      {isNew ? (
        <span className={cn("shrink-0 text-xs", asking ? "font-normal" : "font-semibold text-[var(--accent-text)]")}>{asking ? "Waiting for a yes" : "Open"}</span>
      ) : folded && waiting > 0 && !asleep(c) ? (
        <span className="shrink-0 rounded-full bg-[var(--warning-bg)] px-2 text-xs font-semibold text-[var(--warning-text)]">{waiting === 1 ? "1 needs you" : `${waiting} need you`}</span>
      ) : says ? (
        <span className="shrink-0 whitespace-nowrap text-xs font-normal">{says}</span>
      ) : (
        <span role="img" aria-label="Connected" className="mr-1 h-2 w-2 shrink-0 rounded-full bg-[var(--success)]" />
      )}
    </button>
  );
}

const DOT: Partial<Record<Tone, string>> = { waiting: "bg-[var(--warning)]", running: "bg-[var(--success)]", failed: "bg-[var(--danger)]", unread: "bg-[var(--accent)]" };
const WORDS: Partial<Record<Tone, string>> = { waiting: "text-[var(--warning-text)]", failed: "text-[var(--danger)]", missing: "text-[var(--danger)]" };

function ProjectRow({ row, computer, now, active, onClick }: { row: Row; computer: string; now: number; active: boolean; onClick: () => void }) {
  const { project, tone, text, updated } = row;
  return (
    <button type="button" aria-current={active ? "true" : undefined} onClick={onClick} className={cn("flex min-h-[3.25rem] w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left", ring, active ? "bg-[color-mix(in_srgb,var(--accent)_12%,transparent)]" : "hover:bg-[var(--hover)] active:bg-[var(--hover)]")}>
      <span className="relative shrink-0">
        <Tile computer={computer} project={project} />
        {DOT[tone] ? <span aria-hidden className={cn("absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--bg)]", DOT[tone])} /> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-[15px] text-[var(--text)] md:text-sm", tone === "waiting" || tone === "unread" ? "font-semibold" : "font-medium")}>{project.name}</span>
        <span className={cn("block truncate text-[13px] md:text-xs", WORDS[tone] ?? "text-[var(--text-muted)]")}>{text}</span>
      </span>
      {updated > 0 ? (
        <time dateTime={new Date(updated).toISOString()} className="shrink-0 self-start pt-0.5 text-xs tabular-nums text-[var(--text-muted)]">
          {ago(updated, now)}
        </time>
      ) : null}
    </button>
  );
}

/** The same colours, chosen the same way, as in the app: `app/ui/src/features/sidebar/ProjectTile.tsx`. */
const FILLS = ["#b9583a", "#96690f", "#5b7a3d", "#36797a", "#5a6ca3", "#90587f"];
function fillOf(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return FILLS[h % FILLS.length];
}

function Tile({ computer, project }: { computer: string; project: Project }) {
  const [icon, setIcon] = useState<string | null>(null);
  const { id, icon: version } = project;
  useEffect(() => {
    let live = true;
    void iconOf(computer, project).then(
      (data) => live && data && setIcon(data),
      () => {},
    );
    return () => {
      live = false;
    };
    // A project's other changes don't change its picture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [computer, id, version]);
  if (icon && version)
    return (
      <span aria-hidden className="flex h-8 w-8 items-center justify-center overflow-hidden rounded-lg bg-white ring-1 ring-inset ring-black/10">
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- a file that is no picture */}
        <img src={icon} alt="" className="h-full w-full object-contain" onError={() => setIcon(null)} />
      </span>
    );
  return (
    <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-lg text-sm font-semibold uppercase text-white" style={{ background: fillOf(id) }}>
      {Array.from(project.name.replace(/^[^\p{L}\p{N}]+/u, ""))[0] ?? "?"}
    </span>
  );
}
