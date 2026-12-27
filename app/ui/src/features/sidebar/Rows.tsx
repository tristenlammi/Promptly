import { Archive, ChevronDown, ChevronRight, CircleAlert, GitBranch, Monitor, MoreHorizontal, Pin, Plus } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ContextMenu, DropdownMenu, IconButton, Input, Spinner, type MenuEntry } from "@/components/ui";
import { showRightTab } from "@/app/layout";
import { href, navigate, type Route } from "@/app/router";
import { cn } from "@/lib/cn";
import { isTouch } from "@/lib/touch";
import { plural, shortAgo } from "@/lib/format";
import type { Project, Thread } from "@/protocol";
import { useThere, type Computer } from "@/features/there/store";
import { since } from "@/features/there/words";
import { useFixesReady, useJobsReady } from "@/stores";
import { useSidebar } from "./context";
import { projectMenu, threadMenu } from "./menus";
import { helperTask, standingLine, type Standing, type StandingTone } from "./model";
import { renameProject, updateThread } from "./ops";
import { ProjectTile } from "./ProjectTile";

const focusRing = "focus-ring";

/** What a right click offers. Nothing for another computer's rows: that is done in its own page. */
const RowMenu = ({ items, children }: { items: MenuEntry[]; children: ReactNode }) => (items.length ? <ContextMenu items={items}>{children}</ContextMenu> : <>{children}</>);

/** Where a row leads: on this computer, or to the same on the one it is on. */
function placed(there: string | null, route: { name: "thread"; threadId: string } | { name: "project"; projectId: string }): Route {
  if (!there) return route;
  return { name: "there", computer: there, at: route.name === "thread" ? { thread: route.threadId } : { project: route.projectId } };
}

/** The mark at the start of a thread's row: what it is doing, readable at a glance. */
export function StatusMark({ thread }: { thread: Thread }) {
  const box = "flex size-4 shrink-0 items-center justify-center";
  switch (thread.status) {
    case "running":
      return (
        <span className={box}>
          <Spinner size="sm" label="Running" className="text-accent-text" />
        </span>
      );
    case "needs_you":
      return (
        <span className={box}>
          <span role="img" aria-label="Needs you" className="size-2 rounded-full bg-warning ring-4 ring-warning-soft" />
        </span>
      );
    case "failed":
      return (
        <span className={box}>
          <CircleAlert role="img" aria-label="Failed" className="size-3.5 text-danger-text" />
        </span>
      );
    default:
      return (
        <span className={box}>
          {thread.unread ? (
            <span role="img" aria-label="Unread" className="size-2 rounded-full bg-accent" />
          ) : (
            <span role="img" aria-label="Idle" className="size-1.5 rounded-full border border-fg-disabled" />
          )}
        </span>
      );
  }
}

/** A text field in place of a name: Enter keeps it, Esc and clicking away undo or keep as noted. */
function InlineRename({ value, label, onSave, onDone, className }: { value: string; label: string; onSave: (v: string) => Promise<boolean> | boolean; onDone: () => void; className?: string }) {
  const [text, setText] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const commit = async () => {
    if (finished.current) return;
    finished.current = true;
    const next = text.trim();
    if (next && next !== value) await onSave(next);
    onDone();
  };
  return (
    <Input
      ref={ref}
      size="sm"
      aria-label={label}
      className={className}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") void commit();
        if (e.key === "Escape") {
          finished.current = true;
          onDone();
        }
      }}
      onBlur={() => void commit()}
    />
  );
}

const hoverActions =
  "touch-shown absolute right-1 top-1/2 flex -translate-y-1/2 items-center rounded-md opacity-0 transition-opacity " +
  "group-hover/row:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100";

/** How a helper's thread stands, as a dot: working, waiting for the person, failed, finished and not yet looked at, or done. */
function helperMark(t: Thread): { dot: string; label: string } {
  switch (t.status) {
    case "running":
      return { dot: "bg-accent motion-safe:animate-pulse", label: "Working" };
    case "needs_you":
      return { dot: "bg-warning", label: "Needs you" };
    case "failed":
      return { dot: "bg-danger", label: "Failed" };
    default:
      return t.unread ? { dot: "bg-success", label: "Finished" } : { dot: "bg-success opacity-50", label: "Idle" };
  }
}

/** Under a project's row: a short way in, behind a thin rule. One level deeper under a nested thread. */
const nested = (depth: 1 | 2) => cn("h-full pr-2", depth === 1 ? "pl-8" : "pl-12");
const nestedRule = "relative h-full border-l border-border pl-1.5";

function worktreeTitle(t: Thread): string {
  const ws = t.workspace;
  return `Works in its own worktree${ws.branch ? ` on ${ws.branch}` : ""}${ws.base_branch ? `, started from ${ws.base_branch}` : ""}`;
}

/** Another top-level thread of a project, nested under the project's row: one line, its state and its title. */
export function ThreadRow({ thread }: { thread: Thread }) {
  const a = useSidebar();
  const current = a.currentThreadId === thread.id;
  const renaming = a.renamingId === thread.id;
  const worktree = thread.workspace.kind === "worktree";
  const items = a.there ? [] : threadMenu(thread, a);
  const to = placed(a.there, { name: "thread", threadId: thread.id });
  return (
    <RowMenu items={items}>
      <div className={cn("group/row", nested(1))} data-thread-id={thread.id}>
        <div className={nestedRule}>
          {renaming ? (
            <div className="flex h-full items-center gap-1.5 pl-2 pr-1">
              <StatusMark thread={thread} />
              <InlineRename
                className="min-w-0 flex-1"
                label="Thread title"
                value={thread.title}
                onSave={(title) => updateThread(thread.id, { title }, "Couldn't rename the thread")}
                onDone={() => a.setRenamingId(null)}
              />
            </div>
          ) : (
            <>
              <a
                data-primary
                href={href(to)}
                aria-current={current ? "page" : undefined}
                title={thread.title}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault();
                  navigate(to);
                }}
                onKeyDown={(e) => {
                  if (e.key === "F2" && !a.there) {
                    e.preventDefault();
                    a.setRenamingId(thread.id);
                  }
                }}
                className={cn(
                  "flex h-full items-center gap-1.5 rounded-md px-2 text-sm text-fg-muted",
                  focusRing,
                  current ? "bg-active font-medium text-fg" : "hover:bg-hover hover:text-fg",
                  thread.archived && "opacity-70",
                )}
              >
                <StatusMark thread={thread} />
                <span className={cn("min-w-0 flex-1 truncate", thread.unread && !current && "font-semibold text-fg")}>{thread.title}</span>
                {worktree ? (
                  <span className="shrink-0 text-fg-subtle group-hover/row:invisible pointer-coarse:mr-6" title={worktreeTitle(thread)}>
                    <GitBranch aria-label="Own worktree" role="img" className="size-3" />
                  </span>
                ) : null}
              </a>
              <div className={hoverActions} hidden={items.length === 0}>
                <DropdownMenu trigger={<IconButton size="xs" label={`Actions for ${thread.title}`} icon={<MoreHorizontal />} />} items={items} />
              </div>
            </>
          )}
        </div>
      </div>
    </RowMenu>
  );
}

/** A helper's own thread, under the chat it works for: "<task> · <helper>". */
export function HelperRow({ thread, depth = 1 }: { thread: Thread; depth?: 1 | 2 }) {
  const a = useSidebar();
  const current = a.currentThreadId === thread.id;
  const mark = helperMark(thread);
  const to = placed(a.there, { name: "thread", threadId: thread.id });
  const task = helperTask(thread);
  const name = thread.helper?.name ?? "";
  return (
    <div className={nested(depth)} data-thread-id={thread.id}>
      <div className={nestedRule}>
        <a
          data-primary
          href={href(to)}
          aria-current={current ? "page" : undefined}
          title={`${task} · ${name}`}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            navigate(to);
          }}
          className={cn(
            "flex h-full items-center gap-1.5 rounded-md px-2 text-sm text-fg-muted",
            focusRing,
            current ? "bg-active font-medium text-fg" : "hover:bg-hover hover:text-fg",
            thread.archived && "opacity-70",
          )}
        >
          <span className="flex size-4 shrink-0 items-center justify-center">
            <span role="img" aria-label={mark.label} className={cn("size-2 rounded-full", mark.dot)} />
          </span>
          <span className={cn("min-w-0 truncate", thread.unread && !current && "font-medium text-fg")}>{task}</span>
          <span className={cn("max-w-[45%] shrink-0 truncate", !current && "text-fg-subtle")}>· {name}</span>
        </a>
      </div>
    </div>
  );
}

/** "3 finished": the helpers' threads folded away under a chat; a click shows them in place. */
export function EarlierRow({ count, expanded, onToggle, depth = 1 }: { count: number; expanded: boolean; onToggle: () => void; depth?: 1 | 2 }) {
  return (
    <div className={nested(depth)}>
      <div className={nestedRule}>
        <button
          type="button"
          data-primary
          aria-expanded={expanded}
          title={expanded ? "Hide the finished helpers" : "Show the finished helpers"}
          onClick={onToggle}
          className={cn("flex h-full w-full items-center gap-1.5 rounded-md px-2 text-left text-sm text-fg-subtle hover:bg-hover hover:text-fg", focusRing)}
        >
          <Archive aria-hidden className="size-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{count} finished</span>
          {expanded ? <ChevronDown aria-hidden className="size-3 shrink-0" /> : <ChevronRight aria-hidden className="size-3 shrink-0" />}
        </button>
      </div>
    </div>
  );
}

/** The dot on a project's tile, and the colour of its second line. */
const STANDING: Record<StandingTone, { dot: string | null; text: string }> = {
  missing: { dot: "bg-warning", text: "text-warning-text" },
  waiting: { dot: "bg-warning", text: "text-warning-text" },
  running: { dot: "bg-accent motion-safe:animate-pulse", text: "text-accent-text" },
  failed: { dot: "bg-danger", text: "text-danger-text" },
  unread: { dot: "bg-success", text: "text-fg-muted" },
  idle: { dot: null, text: "text-fg-subtle" },
};

/**
 * A project: one row that stands for all of it. A click opens its Main chat (made on the way,
 * the first time). The second line says the one thing most worth knowing, from any of its
 * chats, and the count at the right goes straight to what waits. The chevron, shown on hover,
 * opens the project up to list its other chats underneath.
 */
export function ProjectRow({ project, main, expanded, count, standing, pinned, archived }: { project: Project; main: Thread | null; expanded: boolean; count: number; standing: Standing; pinned: boolean; archived: boolean }) {
  const a = useSidebar();
  const renaming = a.renamingId === project.id;
  const here = a.currentProjectId === project.id;
  const page = main && a.currentThreadId ? a.currentThreadId === main.id : here && a.currentThreadId === null;
  // One of its other chats is open: the row stands for it while they are folded away.
  const active = page || (here && !expanded);
  const items = a.there ? [] : projectMenu(project, a, main);
  // Fixes that wait to be merged, counted only where issues are on.
  const fixes = useFixesReady(project.id, !a.there && !!project.setup?.issues?.enabled);
  const jobs = useJobsReady(a.there ? null : project.id);
  // Main, when it is known here; else the project, which sets it up or goes on to it.
  const route = placed(a.there, main ? { name: "thread", threadId: main.id } : { name: "project", projectId: project.id });
  const line = standingLine(project, standing);
  const tone = STANDING[line.tone];
  const waiting = standing.waiting;
  const tile = (
    <span className={cn("relative shrink-0", archived && "opacity-50")}>
      <ProjectTile project={project} there={a.there} />
      {tone.dot ? <span aria-hidden data-standing={line.tone} className={cn("absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-sidebar", tone.dot)} /> : null}
    </span>
  );
  if (renaming)
    return (
      <div className="flex h-full items-center gap-2.5 px-4" data-project-id={project.id}>
        {tile}
        <InlineRename
          className="min-w-0 flex-1"
          label="Project name"
          value={project.name}
          onSave={(name) => renameProject(project.id, name)}
          onDone={() => a.setRenamingId(null)}
        />
      </div>
    );
  return (
    <RowMenu items={items}>
      <div className="group/row relative h-full px-2 py-px" data-project-id={project.id}>
        <div className={cn("relative flex h-full items-center gap-2 rounded-lg px-2", active ? "bg-accent-soft" : "hover:bg-hover")}>
          {/* The link is the whole row (its ::after covers it); the buttons sit above it. */}
          <a
            data-primary
            href={href(route)}
            aria-current={page ? "page" : active ? "true" : undefined}
            title={project.exists ? project.path : `${project.path}\nThis folder is no longer on this computer. It may have been moved or deleted, or its drive may be unplugged.`}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              navigate(route);
            }}
            onKeyDown={(e) => {
              if (e.key === "F2" && !a.there) {
                e.preventDefault();
                a.setRenamingId(project.id);
              }
            }}
            className="flex min-w-0 flex-1 items-center gap-2.5 outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-ring"
          >
            {tile}
            <span className="min-w-0 flex-1">
              <span className={cn("flex items-center gap-1 text-sm", archived ? "text-fg-muted" : "text-fg", standing.unread.length > 0 || waiting.length > 0 ? "font-semibold" : "font-medium")}>
                <span className="min-w-0 truncate">{project.name}</span>
                {pinned && !archived ? <Pin role="img" aria-label="Pinned" className="size-3 shrink-0 text-fg-subtle" /> : null}
              </span>
              <span className={cn("block truncate text-xs", tone.text)}>{line.text}</span>
            </span>
          </a>
          <div className="flex h-[37px] shrink-0 flex-col items-end justify-between">
            {standing.updated_at > 0 ? (
              <time className="text-2xs tabular-nums text-fg-subtle group-focus-within/row:invisible group-hover/row:invisible" dateTime={new Date(standing.updated_at).toISOString()}>
                {shortAgo(standing.updated_at, a.now)}
              </time>
            ) : null}
            {waiting.length > 0 || fixes > 0 || jobs > 0 ? (
              <span className="flex items-center gap-1">
                {fixes > 0 ? (
                  <button
                    type="button"
                    title={`${fixes === 1 ? "A fix is" : `${fixes} fixes are`} ready to merge. Show the issues.`}
                    onClick={() => {
                      navigate(route);
                      showRightTab("issues", { toggle: false });
                    }}
                    className={cn("relative rounded-full px-1.5 text-2xs font-medium tabular-nums text-accent-text hover:bg-accent-soft", focusRing)}
                  >
                    {plural(fixes, "fix", "fixes")}
                  </button>
                ) : null}
                {jobs > 0 ? (
                  <button
                    type="button"
                    title={`${jobs === 1 ? "A repeat job's work is" : `The work of ${jobs} repeat jobs is`} ready to merge. Show the jobs.`}
                    onClick={() => {
                      navigate(route);
                      showRightTab("jobs", { toggle: false });
                    }}
                    className={cn("relative rounded-full px-1.5 text-2xs font-medium tabular-nums text-accent-text hover:bg-accent-soft", focusRing)}
                  >
                    {plural(jobs, "job")}
                  </button>
                ) : null}
                {waiting[0] ? (
                  <button
                    type="button"
                    aria-label={`${plural(waiting.length, "chat needs", "chats need")} you in ${project.name}`}
                    title={`Open “${waiting[0].title}”`}
                    onClick={() => navigate(placed(a.there, { name: "thread", threadId: waiting[0]!.id }))}
                    className={cn("relative inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-2xs font-semibold tabular-nums text-on-accent hover:bg-accent-hover", focusRing)}
                  >
                    {waiting.length > 9 ? "9+" : waiting.length}
                  </button>
                ) : null}
              </span>
            ) : null}
          </div>
          <div
            className={cn(
              "touch-shown absolute right-1.5 top-1 flex items-center opacity-0 transition-opacity pointer-coarse:static pointer-coarse:gap-2 group-hover/row:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100",
            )}
          >
            {count > 0 ? (
              <IconButton
                size="xs"
                label={expanded ? "Hide nested chats" : "Show nested chats"}
                aria-expanded={expanded}
                icon={expanded ? <ChevronDown /> : <ChevronRight />}
                onClick={() => a.toggleProject(project.id, expanded)}
              />
            ) : null}
            {/* Under a finger it is in the menu beside it, which leaves the name its room. */}
            {isTouch || a.there ? null : <IconButton size="xs" label={`New thread in ${project.name}`} icon={<Plus />} onClick={() => a.newThread(project.id)} />}
            {items.length ? <DropdownMenu trigger={<IconButton size="xs" label={`Actions for ${project.name}`} icon={<MoreHorizontal />} />} items={items} /> : null}
          </div>
        </div>
      </div>
    </RowMenu>
  );
}

/** "Archived": the projects put away at the bottom of the list; a click shows them in place. */
export function ArchivedProjectsRow({ count, expanded, onToggle }: { count: number; expanded: boolean; onToggle: () => void }) {
  return (
    <div className="flex h-full items-end px-2 pb-0.5">
      <button
        type="button"
        data-primary
        aria-expanded={expanded}
        aria-label={`Archived projects, ${count}`}
        onClick={onToggle}
        className={cn("flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-fg-subtle hover:bg-hover hover:text-fg", focusRing)}
      >
        <Archive aria-hidden className="size-3.5 shrink-0" />
        <span className="flex-1">Archived</span>
        <span className="tabular-nums">{count}</span>
        {expanded ? <ChevronDown aria-hidden className="size-3.5 shrink-0" /> : <ChevronRight aria-hidden className="size-3.5 shrink-0" />}
      </button>
    </div>
  );
}

/**
 * A computer, over the projects on it: this one first, then the person's others. One that is off
 * is folded up, and says since when.
 */
export function ComputerRow({ name, here, computer, folded, waiting, onToggle }: { name: string; here: boolean; computer: Computer | null; folded: boolean; waiting: number; onToggle: () => void }) {
  const standing = computer?.standing ?? "on";
  const asking = useThere((s) => !!s.knock?.code && s.knock.computer === computer?.id);
  const asleep = standing === "off" || standing === "shut";
  const says = here ? "This computer" : standing === "off" ? `Off${since(computer?.since ?? 0)}` : standing === "shut" ? "Not shared" : standing === "connecting" ? "Connecting…" : standing === "trouble" ? "Can't be opened" : null;
  return (
    <div className="flex h-full items-end px-2 pb-0.5">
      <button
        type="button"
        data-primary
        data-computer={computer?.id ?? "here"}
        aria-expanded={standing === "new" ? undefined : !folded}
        onClick={onToggle}
        className={cn("flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-sm font-semibold text-fg-muted hover:bg-hover hover:text-fg", asleep && "opacity-70", focusRing)}
      >
        <Monitor aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 truncate">{name}</span>
        {standing === "new" ? null : <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-fg-subtle motion-safe:transition-transform motion-safe:duration-200", !folded && "rotate-90")} />}
        <span className="flex-1" />
        {folded && waiting > 0 && !asleep ? (
          <span className="shrink-0 rounded-full bg-warning-soft px-1.5 text-2xs font-medium text-warning-text">{plural(waiting, "needs you", "need you")}</span>
        ) : standing === "new" ? (
          <span className={cn("shrink-0 text-xs", asking ? "font-normal text-fg-subtle" : "font-medium text-accent-text")}>{asking ? "Waiting for a yes" : "Open"}</span>
        ) : says ? (
          <span className="shrink-0 whitespace-nowrap text-xs font-normal text-fg-subtle">{says}</span>
        ) : (
          <span role="img" aria-label="Connected" className="mr-1 size-2 shrink-0 rounded-full bg-success" />
        )}
      </button>
    </div>
  );
}
