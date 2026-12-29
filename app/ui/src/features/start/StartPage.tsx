import { ChevronRight, FolderPlus, SquarePen } from "lucide-react";
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useProjectsShowing } from "@/app/dockPrefs";
import { href } from "@/app/router";
import { showRightTab } from "@/app/layout";
import { Button, Spinner } from "@/components/ui";
import { startAddProject } from "@/features/sidebar/adding";
import { helperTask, standingLine } from "@/features/sidebar/model";
import { openNewThread } from "@/features/sidebar/NewThreadDialog";
import { ProjectTile } from "@/features/sidebar/ProjectTile";
import { threadsOf, useListed } from "@/features/there/store";
import { UsageMeters } from "@/features/usage/UsageMeters";
import { usageRings } from "@/features/usage/usage";
import { cn } from "@/lib/cn";
import { plural, shortAgo } from "@/lib/format";
import { waitingWords } from "@/lib/needsYou";
import { useFixesReady, useJobsReady, useOrganising, useProjects, useProviders, useThreads, useUsage } from "@/stores";
import { brief, greeting, startPage, type Item, type Place } from "./model";

/** The time, every minute while the page is looked at. */
function useNow(): number {
  const showing = useProjectsShowing();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!showing) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, [showing]);
  return now;
}

/** What a chat goes by here: a project's Main chat by the project's name. */
const nameOf = ({ thread, project, main }: Item) => (main ? project.name : helperTask(thread) || "Untitled");
const SHOWN = 5;
/** What was last said in it, without the marks of its layout. */
const lastWords = (i: Item) => i.thread.preview?.replace(/[*`#>]+/g, "").trim() || whose(i);
/** What it waits for, in a few words. */
export function asking({ thread }: Pick<Item, "thread">): string {
  switch (thread.status === "needs_you" ? null : thread.waits_for) {
    case "question":
      return "Has a question for you";
    case "plan":
      return "Has a plan ready to start";
    case "plan_limit":
      return "Has used what one plan may";
    case "versions":
      return "Has versions to choose from";
    default:
      return "Asks before going on";
  }
}
/** And under it, whose it is. */
const whose = ({ project, main }: Item) => (main ? "Main chat" : project.name);
const linkTo = ({ thread, there }: Item) => href(there ? { name: "there", computer: there, at: { thread: thread.id } } : { name: "thread", threadId: thread.id });

/**
 * Projects' start page, in the manner of the Promptly side's board: how things stand in a
 * sentence, what waits for the person, what is being worked on, what to go on with, and
 * every project.
 */
export function StartPage() {
  const { projects } = useProjects();
  const { threads } = useThreads(null, { includeArchived: true, includeHelpers: true });
  const organising = useOrganising();
  const computers = useListed();
  const now = useNow();
  const start = useMemo(
    () => startPage([{ there: null, projects, threads, organising }, ...computers.filter((c) => c.standing === "on").map((c) => ({ there: c.id, projects: c.projects, threads: threadsOf(c), organising: c.organising }))]),
    [projects, threads, organising, computers],
  );
  const { needs, running, news, goOn, places } = start;
  const computerOf = (there: string | null) => (there ? computers.find((c) => c.id === there)?.name : undefined);
  // Only the ones used last, so that it stays a glance.
  const many = places.length > 10;

  let i = 0;
  const at = (): CSSProperties => ({ "--i": i++ }) as CSSProperties;
  // Two columns of what comes and goes, beside the one that stays. Fewer when there is less.
  const asks = needs.length > 0 && (
    <Tile key="needs" title="Needs you" end={needs.length > 1 ? needs.length : undefined} style={at()}>
      {needs.slice(0, SHOWN).map((n) => (
        <Chat key={n.thread.id} item={n} second={asking(n)} title={`${nameOf(n)}, ${whose(n)}. ${waitingWords(n.thread)}`} />
      ))}
    </Tile>
  );
  const works = running.length > 0 && (
    <Tile key="working" title="Working" end={running.length > 1 ? running.length : undefined} style={at()}>
      {running.slice(0, SHOWN).map((r) => (
        <Chat key={r.thread.id} item={r} second={lastWords(r)} title={`${nameOf(r)}, ${whose(r)}`} end={<Spinner size="sm" label="Working" />} />
      ))}
    </Tile>
  );
  const reads = news.length > 0 && (
    <Tile key="news" title="New for you" end={news.length > 1 ? news.length : undefined} style={at()}>
      {news.slice(0, SHOWN).map((n) => (
        <Chat key={n.thread.id} item={n} second={n.thread.status === "failed" ? <span className="text-danger-text">Stopped with an error</span> : lastWords(n)} title={`${nameOf(n)}, ${whose(n)}`} end={shortAgo(n.thread.updated_at, now)} />
      ))}
    </Tile>
  );
  const goes = goOn.length > 0 && (
    <Tile key="goon" title="Go on with" style={at()}>
      {goOn.map((g) => (
        <Chat key={g.thread.id} item={g} second={computerOf(g.there) ? `${whose(g)}, on ${computerOf(g.there)}` : whose(g)} end={shortAgo(g.thread.updated_at, now)} />
      ))}
    </Tile>
  );
  const columns = [[asks, goes].filter(Boolean), [works, reads].filter(Boolean)].filter((c) => c.length > 0);

  return (
    <main aria-label="Start" className="st-board">
      <div className="st-grid" data-cols={columns.length}>
        <div className="st-col" data-wide="">
          <section aria-label="How things stand" className="st-tile" data-bare="">
            <p className="st-brief text-fg-muted">{greeting(new Date(now).getHours())}.</p>
            <h1 className="st-brief text-fg">
              {brief(start, nameOf).map((s, n) => (
                <span key={n}>
                  {s.map((part, k) =>
                    part.item ? (
                      <a key={k} href={linkTo(part.item)} className="focus-ring">
                        {part.text}
                      </a>
                    ) : (
                      part.text
                    ),
                  )}{" "}
                </span>
              ))}
            </h1>
            <div className="mt-4 flex flex-wrap items-center gap-1">
              <Button variant="primary" icon={<SquarePen />} onClick={() => openNewThread()}>
                New chat
              </Button>
              <Button variant="ghost" icon={<FolderPlus />} onClick={() => void startAddProject()}>
                Add project
              </Button>
            </div>
          </section>
          <Tile title="Projects" end={places.length} style={at()}>
            <div className="st-lines" data-two="">
              {places.slice(0, many ? 10 : places.length).map((p) => (
                <ProjectLine key={`${p.there}:${p.project.id}`} place={p} on={computerOf(p.there)} now={now} />
              ))}
            </div>
            {many ? <p className="pt-2 text-xs text-fg-muted">{places.length - 10} more. Type a name in the box below to find one.</p> : null}
            <Archived />
          </Tile>
          <Usage style={at()} />
        </div>
        {columns.map((tiles, n) => (
          <div key={n} className="st-col">
            {tiles}
          </div>
        ))}
      </div>
    </main>
  );
}

function Tile({ title, end, style, last, children }: { title: string; end?: ReactNode; /** Under everything, where there is one column fewer. */ last?: boolean; style?: CSSProperties; children: ReactNode }) {
  return (
    <section aria-label={title} className="st-tile" data-last={last ? "" : undefined} style={style}>
      <div className="st-cap">
        <h2>{title}</h2>
        {end != null ? <span>{end}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** One chat: a click opens it. The page grows out of the line that was pressed. */
function Chat({ item, second, end, title }: { item: Item; second: ReactNode; end?: ReactNode; title?: string }) {
  return (
    <a href={linkTo(item)} data-grow="" className="st-l" title={title}>
      <ProjectTile project={item.project} there={item.there} />
      <span className="st-words">
        <span>{nameOf(item)}</span>
        <span className="st-second">{second}</span>
      </span>
      {end ? <span className="st-end">{end}</span> : null}
    </a>
  );
}

const TONE = { missing: "text-warning-text", waiting: "text-warning-text", failed: "text-danger-text", running: "", unread: "", idle: "" } as const;

/** One project: how it stands, and what is ready in it. */
function ProjectLine({ place: { project, standing, there }, on, now }: { place: Place; on?: string; now: number }) {
  const fixes = useFixesReady(project.id, !there && !!project.setup?.issues?.enabled);
  const jobs = useJobsReady(there ? null : project.id);
  const line = standingLine(project, standing);
  const to = href(there ? { name: "there", computer: there, at: { project: project.id } } : { name: "project", projectId: project.id });
  const ready = [fixes ? `${plural(fixes, "fix", "fixes")} ready` : null, jobs ? `${plural(jobs, "job")} ready` : null].filter(Boolean).join(", ");
  return (
    <a
      href={to}
      data-grow=""
      className="st-l"
      title={project.path}
      // What is ready is what the person comes for.
      onClick={() => ready && showRightTab(fixes ? "issues" : "jobs", { toggle: false })}
    >
      <ProjectTile project={project} there={there} />
      <span className="st-words">
        <span>{project.name}</span>
        <span className="st-second">
          <span className={TONE[line.tone]}>{line.text}</span>
          {on ? `, on ${on}` : ""}
        </span>
      </span>
      <span className="st-end">
        {ready ? <span className="text-accent-text">{ready}</span> : standing.running > 0 ? <Spinner size="sm" label="Working" /> : standing.updated_at > 0 ? shortAgo(standing.updated_at, now) : null}
      </span>
    </a>
  );
}

/** The projects that were put away, of this computer: one line, that opens in place. */
function Archived() {
  const { projects } = useProjects();
  const { archived } = useOrganising();
  const [open, setOpen] = useState(false);
  const away = projects.filter((p) => p.id in archived);
  if (away.length === 0) return null;
  return (
    <div className="pt-1.5">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="focus-ring flex h-small items-center gap-1 rounded-row text-xs text-fg-muted transition-colors hover:text-fg">
        <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} />
        {plural(away.length, "archived project")}
      </button>
      {open ? (
        <div className="st-lines" data-two="">
          {away.map((p) => (
            <a key={p.id} href={href({ name: "project", projectId: p.id })} data-grow="" className="st-l text-fg-muted" title={p.path}>
              <ProjectTile project={p} />
              <span className="st-words">
                <span>{p.name}</span>
              </span>
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** How much of the subscriptions is used. Nothing when no agent says. */
function Usage({ style }: { style: CSSProperties }) {
  const providers = useProviders();
  const { limits } = useUsage();
  if (usageRings(providers, limits).length === 0) return null;
  return (
    <Tile title="Your subscriptions" style={style} last>
      <UsageMeters told />
    </Tile>
  );
}
