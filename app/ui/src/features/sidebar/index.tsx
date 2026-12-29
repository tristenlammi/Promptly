import { useVirtualizer } from "@tanstack/react-virtual";
import { FolderPlus, ListFilter, Minimize2, PanelLeft, Search, SquarePen, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Button, EmptyState, IconButton, Input, Skeleton } from "@/components/ui";
import { useCurrentProjectId, useCurrentThreadId } from "@/app/context";
import { toggleSidebar } from "@/app/layout";
import { navigate } from "@/app/router";
import { useRegisterCommands } from "@/lib/commands";
import { isAway } from "@/lib/away";
import { APP_ACTIONS, useShortcut } from "@/lib/keys";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/format";
import type { Project, Thread } from "@/protocol";
import { showTab, updateUiSettings, useOrganising, useProjects, useSettings, useThreads, useUiSetting } from "@/stores";
import { SidebarContext, type SidebarActions } from "./context";
import { SidebarFooter } from "./Footer";
import { UpdateNotice } from "@/features/updates";
import { letIn, threadsOf, useListed, useOpenThere, useThere, type Computer } from "@/features/there";
import { buildRows, filtersActive, joinParts, NO_FILTERS, projectStanding, ROW_HEIGHT, threadOrder, type Filters, type Line, type Part } from "./model";
import { openNewThread } from "./NewThreadDialog";
import { startAddProject } from "./adding";
import { goToWaiting, searchWanted, stepThread } from "./going";
import { RemoveProjectDialog } from "./ProjectDialogs";
import { openProjectSettings } from "./AppDialogs";
import { ArchivedProjectsRow, ComputerRow, EarlierRow, HelperRow, ProjectRow, ThreadRow } from "./Rows";
import { SIDEBAR_ACTIONS } from "./shortcuts";
import { Logo } from "@/components/Logo";
import { ProjectTabs } from "./ProjectTabs";
import { TabDialog, type TabAsk } from "./TabDialog";
import { DeleteThreadDialog } from "./ThreadDialogs";

export { AppDialogs } from "./AppDialogs";

/** More rows than this are drawn through the virtualiser; fewer are all drawn. */
const VIRTUALIZE_AFTER = 80;
const NONE_OPEN: Record<string, boolean> = {};
/** For the archived projects of this computer, among those of others. */
const HERE = "here";
const isAsleep = (c: Computer | null | undefined) => c?.standing === "off" || c?.standing === "shut";
/** A computer that is off is folded of its own accord, whatever was chosen while it was on. */
const foldKey = (c: Computer | null) => (!c ? HERE : isAsleep(c) ? `${c.id}:off` : c.id);

/**
 * The left panel: one row per project, which says how all of it stands and opens its Main chat.
 * A project's other chats are listed under it only while the person has opened it up.
 */
export function Sidebar({ framed = false }: { /** With the dock below it, which has the ways to everywhere else. */ framed?: boolean }) {
  const { projects, status: projectsStatus } = useProjects();
  // Helpers' own threads too: they are drawn under the thread they work for.
  const { threads } = useThreads(null, { includeArchived: true, includeHelpers: true });
  const threadHere = useCurrentThreadId();
  const projectHere = useCurrentProjectId();
  // The person's other computers, whose projects are listed under this one's.
  const computers = useListed();
  const nameHere = useThere((s) => s.here);
  const openThere = useOpenThere();
  const currentThreadId = openThere?.thread ?? threadHere;
  const currentProjectId = openThere?.project ?? projectHere;
  const folds = useUiSetting<Record<string, boolean>>("sidebar.computers", NONE_OPEN);
  const open = useUiSetting<Record<string, boolean>>("sidebar.open", NONE_OPEN);

  const organising = useOrganising();
  const savedTab = useUiSetting<string | null>("sidebar.tab", null);
  /** The tab showing; null: every project. */
  const tab = organising.tabs.find((t) => t.id === savedTab) ?? null;
  const tabId = tab?.id ?? null;

  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [filtersShown, setFiltersShown] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Thread | null>(null);
  const [removing, setRemoving] = useState<Project | null>(null);
  const [tabAsk, setTabAsk] = useState<TabAsk | null>(null);
  const [archivedOpen, setArchivedOpen] = useState<Record<string, boolean>>({});
  // For which threads the folded "N finished" helpers are shown. Not kept between visits.
  const [earlierOpen, setEarlierOpen] = useState<Record<string, boolean>>({});
  const [now, setNow] = useState(() => Date.now());
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const tabName = tab?.name ?? null;
  const others = useMemo(() => computers.map((computer) => ({ computer, threads: threadsOf(computer) })), [computers]);
  const rows = useMemo<Line[]>(() => {
    const waitingIn = (own: Thread[]) => projectStanding(own, null).waiting.length;
    const mine = buildRows({ projects, threads, filters, open, earlierOpen, organising, tab: tabId, archivedOpen: !!archivedOpen[HERE] });
    const looking = filtersActive(filters);
    const parts: Part[] = projects.length ? [{ there: null, name: nameHere, folded: !looking && !!folds[HERE], waiting: waitingIn(threads), rows: mine }] : [];
    for (const { computer: c, threads: own } of others) {
      // A tab of the same name there holds what belongs in this one.
      const its = tabName === null ? null : (c.organising.tabs.find((t) => t.name.toLowerCase() === tabName.toLowerCase())?.id ?? "");
      const listed = its === "" && !filters.query.trim() ? [] : buildRows({ projects: c.projects, threads: own, filters, open, earlierOpen, organising: c.organising, tab: its, archivedOpen: !!archivedOpen[c.id] });
      if (listed.length === 0 && (looking || tabName !== null || c.standing !== "new")) continue;
      parts.push({ there: c.id, name: c.name, folded: !looking && (folds[foldKey(c)] ?? isAsleep(c)), waiting: waitingIn(own), rows: listed });
    }
    return joinParts(looking ? parts.filter((p) => p.rows.length > 0) : parts, others.some((o) => o.computer.standing !== "on" && o.computer.standing !== "connecting"));
  }, [projects, threads, filters, open, earlierOpen, organising, tabId, tabName, archivedOpen, others, folds, nameHere]);

  // Going to a project that is not in the tab showing (from the palette, or the next one that
  // needs you) brings its own tab up. Once per project gone to: looking at another tab stays put.
  const settled = useSettings() !== null;
  const followed = useRef<string | null>(null);
  useEffect(() => {
    if (!settled || !projectHere || followed.current === projectHere) return;
    followed.current = projectHere;
    const its = organising.tabOf[projectHere] ?? null;
    if (tabId && its !== tabId) void showTab(its);
  }, [settled, projectHere, organising, tabId]);

  const counts = useMemo(() => {
    // What the chips would show: the tab's projects, without the archived ones.
    const here = new Set(projects.filter((p) => (!tabId || organising.tabOf[p.id] === tabId) && !(p.id in organising.archived)).map((p) => p.id));
    const listed = threads.filter((t) => here.has(t.project_id)).concat(tabId ? [] : others.flatMap((o) => o.threads));
    const live = listed.filter((t) => !t.archived);
    return {
      running: live.filter((t) => t.status === "running").length,
      unread: live.filter((t) => t.unread).length,
      archived: listed.length - live.length,
    };
  }, [threads, projects, tabId, organising, others]);

  // ---- project actions
  const actions = useMemo<SidebarActions>(
    () => ({
      now,
      currentThreadId,
      currentProjectId,
      renamingId,
      setRenamingId,
      toggleProject: (id, expanded) => updateUiSettings({ sidebar: { open: { [id]: expanded ? null : true } } }),
      newThread: (id) => openNewThread(id),
      deleteThread: setDeleting,
      removeProject: setRemoving,
      projectSettings: (p) => openProjectSettings(p.id),
      organising,
      newTab: (p) => setTabAsk({ tab: null, projectId: p.id }),
      there: null,
    }),
    [now, currentThreadId, currentProjectId, renamingId, organising],
  );
  const actionsThere = useMemo(() => new Map(others.map(({ computer: c }) => [c.id, { ...actions, there: c.id, organising: c.organising }])), [actions, others]);

  const toggleComputer = useCallback(
    (id: string | null, folded: boolean) => {
      const c = computers.find((x) => x.id === id) ?? null;
      if (c?.standing === "new") letIn(c.id);
      else updateUiSettings({ sidebar: { computers: { [foldKey(c)]: !folded } } });
    },
    [computers],
  );

  // ---- virtual list
  const virtualize = rows.length > VIRTUALIZE_AFTER;
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => ROW_HEIGHT[rows[i]?.kind ?? "thread"],
    getItemKey: (i) => rows[i]?.key ?? i,
    overscan: 12,
  });
  const layout = useMemo(() => {
    const starts: number[] = [];
    let y = 0;
    for (const r of rows) {
      starts.push(y);
      y += ROW_HEIGHT[r.kind];
    }
    return { starts, total: y };
  }, [rows]);
  const visible = virtualize
    ? virtualizer.getVirtualItems().map((v) => ({ index: v.index, start: v.start, size: v.size }))
    : rows.map((r, index) => ({ index, start: layout.starts[index] ?? 0, size: ROW_HEIGHT[r.kind] }));
  const totalSize = virtualize ? virtualizer.getTotalSize() : layout.total;

  // ---- keyboard: moving through rows
  const [pendingFocus, setPendingFocus] = useState<string | null>(null);
  const attempts = useRef(0);
  const rangeSig = visible.length ? `${visible[0]?.index}-${visible[visible.length - 1]?.index}` : "";
  const focusRow = (key: string) => {
    const index = rows.findIndex((r) => r.key === key);
    if (index < 0) return;
    if (virtualize) virtualizer.scrollToIndex(index);
    attempts.current = 0;
    setPendingFocus(key);
  };
  useEffect(() => {
    if (!pendingFocus) return;
    const wrap = Array.from(scrollRef.current?.querySelectorAll<HTMLElement>("[data-row-key]") ?? []).find(
      (el) => el.dataset.rowKey === pendingFocus,
    );
    const target = wrap?.querySelector<HTMLElement>("[data-primary]");
    if (target) {
      target.focus();
      setPendingFocus(null);
    } else if (++attempts.current > 3) {
      setPendingFocus(null);
    }
  }, [pendingFocus, rangeSig]);

  const navKeys = useMemo(() => rows.map((r) => r.key), [rows]);

  const onListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (!target.closest("[data-primary]")) return;
    const key = target.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    if (!key) return;
    const i = navKeys.indexOf(key);
    const row = rows.find((r) => r.key === key);
    const go = (k: string | undefined) => {
      if (!k) return;
      e.preventDefault();
      focusRow(k);
    };
    switch (e.key) {
      case "ArrowDown":
        if (e.altKey) return;
        go(navKeys[i + 1]);
        break;
      case "ArrowUp":
        if (e.altKey) return;
        if (i === 0) {
          e.preventDefault();
          searchRef.current?.focus();
        } else go(navKeys[i - 1]);
        break;
      case "Home":
        go(navKeys[0]);
        break;
      case "End":
        go(navKeys[navKeys.length - 1]);
        break;
      case "ArrowRight":
        if (row?.kind === "project" && !row.expanded && row.count > 0) {
          e.preventDefault();
          actions.toggleProject(row.project.id, false);
        }
        else if (row?.kind === "computer" && row.folded) {
          e.preventDefault();
          toggleComputer(row.there, true);
        }
        break;
      case "ArrowLeft":
        if (row?.kind === "computer" && !row.folded && computers.find((c) => c.id === row.there)?.standing !== "new") {
          e.preventDefault();
          toggleComputer(row.there, false);
        } else if (row?.kind === "project" && row.expanded && row.count > 0 && !filtersActive(filters)) {
          e.preventDefault();
          actions.toggleProject(row.project.id, true);
        } else if (row?.kind === "thread") go(`${row.there ? `c:${row.there}:` : ""}p:${row.thread.project_id}`);
        else if (row?.kind === "helper" || row?.kind === "earlier") go(row.parentKey);
        break;
    }
  };

  /** What waits on the person in any project, latest first. */
  const waitingHere = useMemo(() => projectStanding(threads, null).waiting, [threads]);
  const waiting = useMemo(() => [...waitingHere, ...others.flatMap((o) => (o.computer.standing === "on" ? projectStanding(o.threads, null).waiting : []))], [waitingHere, others]);

  /** The same, counted per tab, so that nothing waits unseen behind another tab. */
  const waitingIn = useMemo(() => {
    const n: Record<string, number> = {};
    for (const t of waitingHere) {
      const its = organising.tabOf[t.project_id];
      if (its) n[its] = (n[its] ?? 0) + 1;
    }
    return n;
  }, [waitingHere, organising]);

  // ---- keyboard: shortcuts
  const step = (delta: 1 | -1) => stepThread(threadOrder(rows), delta, currentThreadId, currentProjectId);
  const nextNeedsYou = () => goToWaiting(waiting, currentThreadId);
  const focusSearch = () => {
    searchRef.current?.focus();
    searchRef.current?.select();
  };
  useShortcut(SIDEBAR_ACTIONS.search, focusSearch);
  useShortcut(SIDEBAR_ACTIONS.nextThread, () => step(1));
  useShortcut(SIDEBAR_ACTIONS.prevThread, () => step(-1));
  useShortcut(SIDEBAR_ACTIONS.nextNeedsYou, nextNeedsYou);
  // Brought back to search in it (`ListKeys`).
  useEffect(() => {
    if (searchWanted()) searchRef.current?.focus();
  }, []);

  useRegisterCommands(
    [
      { id: "sidebar.search", title: "Search threads", group: "Thread", shortcut: SIDEBAR_ACTIONS.search, run: focusSearch },
      { id: "sidebar.nextThread", title: "Next thread", group: "Thread", shortcut: SIDEBAR_ACTIONS.nextThread, run: () => step(1) },
      { id: "sidebar.prevThread", title: "Previous thread", group: "Thread", shortcut: SIDEBAR_ACTIONS.prevThread, run: () => step(-1) },
      { id: "sidebar.nextNeedsYou", title: "Next thread that needs you", group: "Thread", shortcut: SIDEBAR_ACTIONS.nextNeedsYou, run: nextNeedsYou },
      { id: "sidebar.newTab", title: "New project tab…", group: "Projects", keywords: ["group", "work", "personal"], run: () => setTabAsk({ tab: null, projectId: null }) },
      ...(organising.tabs.length > 0 ? [{ id: "sidebar.tab.all", title: "Show all projects", group: "Projects", run: () => void showTab(null) }] : []),
      ...computers.flatMap((c) => c.projects.map((p) => ({ id: `there.${c.id}.${p.id}`, title: `${p.name} on ${c.name}`, group: "Projects", keywords: ["open", "computer"], run: () => navigate({ name: "there", computer: c.id, at: { project: p.id } }) }))),
      ...organising.tabs.map((t) => ({ id: `sidebar.tab.${t.id}`, title: `Show the ${t.name} projects`, group: "Projects", keywords: ["tab"], run: () => void showTab(t.id) })),
    ],
    // The closures read the latest rows and threads through these.
    [rows, waiting, currentThreadId, currentProjectId, organising, computers],
  );

  const toggleEarlier = useCallback((parentId: string) => setEarlierOpen((o) => ({ ...o, [parentId]: !o[parentId] })), []);
  const toggleArchived = useCallback((there: string | null) => setArchivedOpen((o) => ({ ...o, [there ?? HERE]: !o[there ?? HERE] })), []);
  const toggleFilter = (name: "running" | "unread" | "archived") => setFilters((f) => ({ ...f, [name]: !f[name] }));
  const loading = projectsStatus === "idle" || projectsStatus === "loading";
  const active = filtersActive(filters);
  const chips = filtersShown || filters.running || filters.unread || filters.archived;

  return (
    <SidebarContext.Provider value={actions}>
      <nav aria-label="Projects and threads" className={cn("flex h-full min-w-0 flex-col", framed ? "bg-canvas" : "bg-sidebar")}>
        <div className="flex h-[var(--topbar-height)] shrink-0 items-center gap-1 pl-3 pr-2">
          {framed ? <IconButton label="Back to Start" icon={<Minimize2 />} onClick={() => navigate({ name: "home" })} className="-ml-1" /> : <Logo className="mr-1.5 size-6" />}
          <h2 className="min-w-0 truncate text-lg font-semibold tracking-tight text-fg">Projects</h2>
          {waiting.length > 0 ? (
            <button
              type="button"
              onClick={nextNeedsYou}
              aria-label={plural(waiting.length, "needs you", "need you")}
              title={`${plural(waiting.length, "needs you", "need you")}: go to the next one`}
              className="ui-count ml-1.5 focus-ring"
            >
              {waiting.length > 9 ? "9+" : waiting.length}
            </button>
          ) : null}
          <span className="flex-1" />
          <IconButton label="New thread" shortcut={APP_ACTIONS.newThread} icon={<SquarePen />} onClick={() => openNewThread()} />
          <IconButton label="Hide sidebar" shortcut={APP_ACTIONS.toggleSidebar} icon={<PanelLeft />} onClick={toggleSidebar} />
        </div>
        <div className="flex shrink-0 items-center gap-1 px-3 pb-2 pt-1">
          <Input
            ref={searchRef}
            size="md"
            className="min-w-0 flex-1"
            aria-label="Search projects and threads"
            placeholder="Search"
            leading={<Search />}
            trailing={
              filters.query ? (
                <IconButton size="xs" noTooltip label="Clear the search" icon={<X />} onClick={() => setFilters((f) => ({ ...f, query: "" }))} />
              ) : undefined
            }
            value={filters.query}
            onChange={(e) => setFilters((f) => ({ ...f, query: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                if (filters.query) setFilters((f) => ({ ...f, query: "" }));
                else (e.target as HTMLElement).blur();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                const first = navKeys[0];
                if (first) focusRow(first);
              }
            }}
          />
          <IconButton label="Filter threads" icon={<ListFilter />} aria-expanded={chips} data-on={chips ? "" : undefined} onClick={() => (chips ? (setFiltersShown(false), setFilters((f) => ({ ...NO_FILTERS, query: f.query }))) : setFiltersShown(true))} />
        </div>
        {projects.length > 0 ? (
          <ProjectTabs tabs={organising.tabs} current={tabId} waiting={waitingIn} onNew={() => setTabAsk({ tab: null, projectId: null })} onEdit={(t) => setTabAsk({ tab: t, projectId: null })} />
        ) : null}
        {chips ? (
          <div className="flex shrink-0 items-center gap-1 px-3 pb-1.5 pt-0.5" role="group" aria-label="Filter threads">
            <Chip pressed={filters.running} onClick={() => toggleFilter("running")} label="Running" count={counts.running} />
            <Chip pressed={filters.unread} onClick={() => toggleFilter("unread")} label="Unread" count={counts.unread} />
            <Chip pressed={filters.archived} onClick={() => toggleFilter("archived")} label="Archived" count={counts.archived} />
          </div>
        ) : null}

        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-2" onKeyDown={onListKeyDown}>
          {loading ? (
            <div className="flex flex-col gap-2 px-3 pt-2">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
            </div>
          ) : projects.length === 0 && computers.length === 0 ? (
            <EmptyState
              compact
              title="No projects yet"
              description={isAway() ? "Add one in the Promptly app on your computer." : "Add a folder to start working with an agent in it."}
              action={isAway() ? undefined :
                <Button size="sm" variant="primary" icon={<FolderPlus />} onClick={() => void startAddProject()}>
                  Add a project
                </Button>
              }
            />
          ) : rows.length === 0 ? (
            <EmptyState
              compact
              title={active ? "Nothing matches" : `Nothing in ${tab?.name ?? "here"} yet`}
              description={active ? (tab && !filters.query ? `Only ${tab.name} was looked through. Try another tab, or clear the filters.` : "Try a different word, or clear the filters.") : "Choose which of your projects belong in this tab."}
              action={
                active ? (
                  <Button size="sm" onClick={() => setFilters(NO_FILTERS)}>
                    Clear filters
                  </Button>
                ) : tab ? (
                  <Button size="sm" onClick={() => setTabAsk({ tab, projectId: null })}>
                    Choose projects
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div style={{ height: totalSize }} className="relative w-full">
              {visible.map(({ index, start, size }) => {
                const row = rows[index];
                if (!row) return null;
                return (
                  <div key={row.key} data-row-key={row.key} className={cn("absolute inset-x-0", row.kind !== "computer" && isAsleep(computers.find((c) => c.id === row.there)) && "[&>*]:opacity-60", !virtualize && computers.length > 0 && "motion-safe:animate-fade-in motion-safe:transition-[top] motion-safe:duration-200")} style={{ top: start, height: size }}>
                    <SidebarContext.Provider value={(row.there && actionsThere.get(row.there)) || actions}>
                      <RowView row={row} computers={computers} onToggleEarlier={toggleEarlier} onToggleArchived={toggleArchived} onToggleComputer={toggleComputer} />
                    </SidebarContext.Provider>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <UpdateNotice />
        <SidebarFooter framed={framed} />
      </nav>
      {tabAsk ? <TabDialog ask={tabAsk} onClose={() => setTabAsk(null)} /> : null}
      {deleting ? <DeleteThreadDialog thread={deleting} onClose={() => setDeleting(null)} /> : null}
      {removing ? <RemoveProjectDialog project={removing} onClose={() => setRemoving(null)} /> : null}
    </SidebarContext.Provider>
  );
}

function RowView({ row, computers, onToggleEarlier, onToggleArchived, onToggleComputer }: { row: Line; computers: Computer[]; onToggleEarlier: (parentId: string) => void; onToggleArchived: (there: string | null) => void; onToggleComputer: (id: string | null, folded: boolean) => void }) {
  switch (row.kind) {
    case "computer":
      return <ComputerRow name={row.name} here={row.there === null} computer={computers.find((c) => c.id === row.there) ?? null} folded={row.folded} waiting={row.waiting} onToggle={() => onToggleComputer(row.there, row.folded)} />;
    case "helper":
      return <HelperRow thread={row.thread} depth={row.depth} />;
    case "earlier":
      return <EarlierRow count={row.count} expanded={row.expanded} depth={row.depth} onToggle={() => onToggleEarlier(row.parentId)} />;
    case "project":
      return <ProjectRow project={row.project} main={row.main} expanded={row.expanded} count={row.count} standing={row.standing} pinned={row.pinned} archived={row.archived} />;
    case "archived-projects":
      return <ArchivedProjectsRow count={row.count} expanded={row.expanded} onToggle={() => onToggleArchived(row.there)} />;
    case "thread":
      return <ThreadRow thread={row.thread} />;
  }
}

function Chip({ pressed, onClick, label, count }: { pressed: boolean; onClick: () => void; label: string; count: number }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      title={label === "Archived" ? "Show only archived threads" : `Show only ${label.toLowerCase()} threads`}
      className={cn(
        "inline-flex h-7 min-w-0 items-center gap-1.5 rounded-row px-2.5 text-xs font-medium transition-colors focus-ring",
        pressed ? "bg-active text-fg" : "bg-well text-fg-muted hover:bg-active hover:text-fg",
      )}
    >
      <span className="truncate">{label}</span>
      {count > 0 ? <span className="tabular-nums opacity-70">{count}</span> : null}
    </button>
  );
}
