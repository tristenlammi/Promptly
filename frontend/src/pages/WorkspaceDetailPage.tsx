import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { lazyWithRetry } from "@/utils/lazyWithRetry";
import { cn } from "@/utils/cn";
import { useRecordOpen } from "@/hooks/useRecordOpen";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowUpRight,
  CalendarDays,
  FileText,
  FolderX,
  ChevronRight,
  Clock,
  Columns3,
  Layers,
  Link2,
  Loader2,
  MessageSquare,
  MessagesSquare,
  Monitor,
  Plus,
  Search,
  Shapes,
  StickyNote,
  Table2,
  Share2,
  Upload,
  Users,
  Zap,
  ZapOff,
  X,
} from "lucide-react";

import { Button } from "@/components/shared/Button";
import { ErrorState } from "@/components/shared/Callout";
import { EmptyState } from "@/components/shared/EmptyState";
import { confirm } from "@/components/shared/ConfirmDialog";
import { ConfirmDoubleModal } from "@/components/shared/ConfirmDoubleModal";
import { WORKSPACE_DELETE_LOSES } from "@/components/workspaces/workspaceCopy";
import { useWorkspaceEvents } from "@/hooks/useWorkspaceEvents";
import { ImportConversationsModal } from "@/components/chat/ImportConversationsModal";
import { ShareWorkspaceDialog } from "@/components/chat/ShareWorkspaceDialog";
import { DocumentEditorModal } from "@/components/files/documents/DocumentEditorModal";
import { useDockAside } from "@/components/frame/dockState";
import { TopNav } from "@/components/layout/TopNav";
import {
  parseWikiHref,
  type WikiTarget,
} from "@/components/files/documents/WikiLinkExtension";
// Lazy so the (large) Excalidraw editor chunk only downloads when a
// canvas is actually opened, not on every workspace visit. Wrapped so a
// stale chunk after a redeploy auto-reloads instead of dead-ending on the
// "Failed to fetch dynamically imported module" error boundary.
const WorkspaceCanvasPane = lazyWithRetry(
  () =>
    import("@/components/workspaces/WorkspaceCanvasPane").then((m) => ({
      default: m.WorkspaceCanvasPane,
    })),
  "WorkspaceCanvasPane"
);
// Lazy too — the Fortune-sheet editor chunk is large and only needed when a
// spreadsheet page is opened.
const WorkspaceSheetPane = lazyWithRetry(
  () =>
    import("@/components/workspaces/WorkspaceSheetPane").then((m) => ({
      default: m.WorkspaceSheetPane,
    })),
  "WorkspaceSheetPane"
);
import {
  WorkspaceCommandPalette,
  recordRecentItem,
} from "@/components/workspaces/WorkspaceCommandPalette";
import { WorkspaceBoardPane } from "@/components/workspaces/WorkspaceBoardPane";
import { WorkspaceRosterPane } from "@/components/workspaces/WorkspaceRosterPane";
import { WorkspaceDiscussionPane } from "@/components/workspaces/WorkspaceDiscussionPane";
import { ItemContextToggle } from "@/components/workspaces/ItemPaneHeader";
import { ItemCommentsPanel } from "@/components/workspaces/ItemCommentsPanel";
import { LinkedSection } from "@/components/links/LinkedSection";
import { WorkspaceNavigatorTree } from "@/components/workspaces/WorkspaceNavigatorTree";
import { TaskFormModal } from "@/components/tasks/TaskFormModal";
import { MeetingNotesModal } from "@/components/workspaces/MeetingNotesModal";
import { NewAutomationChooser } from "@/components/tasks/NewAutomationChooser";
import { useCreateTask } from "@/hooks/useTasks";
import { useAvailableModels } from "@/hooks/useProviders";
import { tasksApi } from "@/api/tasks";
import { useIsMobile } from "@/hooks/useIsMobile";
import { WorkspaceDrivePane } from "@/components/workspaces/WorkspaceDrivePane";
import { WorkspaceSearchPane } from "@/components/workspaces/WorkspaceSearchPane";
import { WorkspaceOverviewPane } from "@/components/workspaces/WorkspaceOverviewPane";
import {
  MobileBoardView,
  MobileRosterView,
  MobileSheetView,
} from "@/components/workspaces/MobileReadViews";
import { WorkspaceAutomationPane } from "@/components/workspaces/WorkspaceAutomationPane";
import { WorkspaceSettingsContent } from "@/components/workspaces/WorkspaceSettingsDrawer";
import {
  ItemPreviewContext,
  useItemPreview,
} from "@/components/workspaces/itemPreviewContext";
import { ChatPage } from "./ChatPage";
import { filesApi, type FileItem } from "@/api/files";
import { chatApi } from "@/api/chat";
import { useModelStore } from "@/store/modelStore";
import { type WorkspaceItemNode } from "@/api/workspaces";
import { apiErrorMessage } from "@/utils/apiError";
import { toast } from "@/store/toastStore";
import {
  clearPendingHighlight,
  onPendingHighlight,
  peekPendingHighlight,
  scrollToQuote,
} from "@/components/workspaces/deepCitation";
import {
  useArchiveWorkspace,
  useBulkRemoveConversationsFromWorkspace,
  useCreateWorkspaceItem,
  useDeleteWorkspaceItem,
  useItemBacklinks,
  useMoveWorkspaceItem,
  useSetItemContext,
  useUpdateWorkspaceItem,
  useWorkspace,
  useWorkspaceConversations,
  useWorkspaceTree,
  useDeleteWorkspace,
  useUnarchiveWorkspace,
} from "@/hooks/useWorkspaces";
import { useCanUseAutomations } from "@/hooks/useCanUseAutomations";

/**
 * Workspace detail page (Phase 1c) — rail + main-pane navigator.
 *
 * Left rail: the workspace's item tree (folders / notes / chats).
 * Main pane: the selected item rendered full-height. A note opens the
 * Drive document editor; a chat navigates to its conversation. Settings
 * (instructions, default model, members, usage, pinned files, lifecycle)
 * moved into a slide-over drawer behind the gear button.
 */
export function WorkspaceDetailPage() {
  const canAutomate = useCanUseAutomations();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const {
    data: workspace,
    isLoading,
    error: workspaceError,
    refetch: refetchWorkspace,
  } = useWorkspace(id);
  // Teammates' changes appear without a reload (R-187).
  useWorkspaceEvents(id);
  const { data: conversations } = useWorkspaceConversations(id);
  const { data: tree, isLoading: treeLoading } = useWorkspaceTree(id);
  const [searchParams, setSearchParams] = useSearchParams();

  const [selected, setSelected] = useState<WorkspaceItemNode | null>(null);
  useRecordOpen("workspace_item", selected?.id);
  const [secondary, setSecondary] = useState<WorkspaceItemNode | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [driveOpen, setDriveOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  // Something is open to work on: it gets the whole height.
  useDockAside(!!selected && !settingsOpen && !driveOpen && !searchOpen);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // Phone home: the item list, or the overview (V9 — it wasn't reachable).
  const [mobileTab, setMobileTab] = useState<"items" | "overview">("items");
  const [importOpen, setImportOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [taskChooserOpen, setTaskChooserOpen] = useState(false);
  const [meetingOpen, setMeetingOpen] = useState(false);
  const createTask = useCreateTask();
  const createItem = useCreateWorkspaceItem(id ?? "");
  const { data: taskModels } = useAvailableModels();

  // New automation in this workspace: Simple opens the form (homed here);
  // Advanced creates a blank automation in this workspace and jumps to the
  // flow editor.
  const handleChooseAutomation = async (mode: "simple" | "advanced") => {
    setTaskChooserOpen(false);
    if (mode === "simple") {
      setTaskModalOpen(true);
      return;
    }
    if (!id) return;
    // The workspace's default model when the user can use it, else the
    // first one they can.
    const models = taskModels ?? [];
    const first =
      models.find(
        (m) =>
          m.model_id === workspace?.default_model_id &&
          m.provider_id === workspace?.default_provider_id
      ) ?? models[0];
    let createdId: string | null = null;
    try {
      const created = await createTask.mutateAsync({
        title: "Untitled automation",
        prompt: "Describe what this automation should do.",
        provider_id: first?.provider_id ?? null,
        model_id: first?.model_id ?? null,
        use_web_search: false,
        workspace_id: id,
        frequency: "daily",
        hour: 9,
        minute: 0,
        weekday: null,
        day_of_month: null,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        // Off until the flow is first saved (the save switches it on). A
        // draft someone opened and walked away from used to run its
        // placeholder prompt every day at 09:00 (R-189).
        enabled: false,
        notify: true,
        retention_runs: 30,
      });
      createdId = created.id;
      await tasksApi.promote(created.id);
      await qc.invalidateQueries({ queryKey: ["workspaces", "tree", id] });
      // Open it inline in the workspace shell (rail + top bar stay put),
      // instead of navigating to the standalone Tasks page.
      setSettingsOpen(false);
      setSecondary(null);
      setSelected({
        id: created.id,
        kind: "task",
        ref_id: created.id,
        title: created.title,
        icon: null,
        position: 0,
        indexing_status: null,
        children: [],
      });
    } catch (err) {
      // A draft that never became a flow is useless — don't leave it behind.
      if (createdId) void tasksApi.remove(createdId).catch(() => undefined);
      toast.error(apiErrorMessage(err, "Couldn't create the automation."));
    }
  };
  const qc = useQueryClient();

  // Persist the open item(s) in the URL so a refresh restores the view
  // instead of dropping back to the workspace home. ``item`` is the primary
  // pane; ``item2`` the split-screen secondary.
  const findNode = useCallback(
    (
      nodes: WorkspaceItemNode[] | undefined,
      target: string | null
    ): WorkspaceItemNode | null => {
      if (!nodes || !target) return null;
      for (const n of nodes) {
        if (n.id === target) return n;
        const found = findNode(n.children, target);
        if (found) return found;
      }
      return null;
    },
    []
  );

  // Find a node's parent (nodes carry no ``parent_id``, so walk the tree).
  // Used to redirect a click on a notebook page to the notebook's tabbed
  // pane instead of opening the page standalone.
  const findParent = useCallback(
    (
      nodes: WorkspaceItemNode[] | undefined,
      childId: string,
      parent: WorkspaceItemNode | null = null
    ): WorkspaceItemNode | null => {
      if (!nodes) return null;
      for (const n of nodes) {
        if (n.id === childId) return parent;
        const found = findParent(n.children, childId, n);
        if (found) return found;
      }
      return null;
    },
    []
  );

  // Restore selection from the URL once the tree is available — once per
  // workspace id, so closing an item later doesn't re-open it, and a
  // workspace switch re-reads (and clears stale state).
  const restoredForRef = useRef<string | null>(null);
  // The ``item`` param as this page last wrote (or adopted) it. A URL that
  // differs from it changed from outside — Back / Forward or a link.
  const lastItemRef = useRef<string | null>(null);
  useEffect(() => {
    if (!tree || !id || restoredForRef.current === id) return;
    restoredForRef.current = id;
    lastItemRef.current = searchParams.get("item");
    const primary = findNode(tree, searchParams.get("item"));
    setSelected(primary);
    const split = findNode(tree, searchParams.get("item2"));
    setSecondary(split && split.id !== primary?.id ? split : null);
  }, [tree, id, searchParams, findNode]);

  // Back / Forward moved the URL to another item: open that one. Back used
  // to leave the workspace altogether, phones' back gesture included
  // (R-182).
  useEffect(() => {
    if (!tree || !id || restoredForRef.current !== id) return;
    const urlItem = searchParams.get("item");
    if (urlItem === lastItemRef.current) return;
    lastItemRef.current = urlItem;
    setSelected(findNode(tree, urlItem));
  }, [tree, id, searchParams, findNode]);

  // Mirror the current selection back into the URL. Opening a different
  // primary item pushes a history entry (so Back returns to the previous
  // one); split-pane and other changes replace. Guarded until restore has
  // run for this id so we never clobber the param before reading it.
  useEffect(() => {
    if (restoredForRef.current !== id) return;
    // An outside URL change is being adopted above — don't write over it.
    if (searchParams.get("item") !== lastItemRef.current) return;
    const next = new URLSearchParams(searchParams);
    if (selected) next.set("item", selected.id);
    else next.delete("item");
    if (secondary) next.set("item2", secondary.id);
    else next.delete("item2");
    if (next.toString() !== searchParams.toString()) {
      const primaryChanged =
        (selected?.id ?? null) !== searchParams.get("item");
      lastItemRef.current = selected?.id ?? null;
      setSearchParams(next, { replace: !primaryChanged });
    }
  }, [selected, secondary, id, searchParams, setSearchParams]);

  // ⌘K / Ctrl+K opens the workspace command palette (jump / ask).
  // Capture phase + stopPropagation so it wins over AppLayout's global
  // chat-search binding — inside a workspace, ⌘K means "search *this*
  // workspace", and without the claim both palettes opened stacked.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        e.stopPropagation();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const archive = useArchiveWorkspace();
  const unarchive = useUnarchiveWorkspace();
  const remove = useDeleteWorkspace();
  const bulkRemoveConversations = useBulkRemoveConversationsFromWorkspace(
    id ?? ""
  );

  // Item-link preview (0148): clicking an @-mention pill (note) or a linked
  // shape (canvas) opens the item in a modal rather than jumping to it.
  // Resolve the full tree node so the preview knows the item's title/ref.
  // NOTE: these must stay ABOVE the `!id` early return — a hook that runs
  // only on some renders changes the hook count and crashes React.
  const [previewNode, setPreviewNode] = useState<WorkspaceItemNode | null>(
    null
  );
  const handlePreview = useCallback(
    (node: WorkspaceItemNode) => {
      const full = tree ? findNode(tree, node.id) : null;
      setPreviewNode(full ?? node);
    },
    [tree, findNode]
  );

  if (!id) return null;

  const isArchived = Boolean(workspace?.archived_at);
  const isOwner = (workspace?.role ?? "owner") === "owner";
  const canEdit = (workspace?.access_role ?? "owner") !== "viewer";
  // Settings + members are an admin concern (owner/admin); plain editors
  // edit content only. Mirrors the backend's require_workspace_admin gate.
  const accessRole = workspace?.access_role ?? "owner";
  const canManage = accessRole === "owner" || accessRole === "admin";
  const collaboratorCount = workspace?.collaborators?.length ?? 0;

  // Everything — chats included — opens inline in the main pane so the
  // rail + nav stay put. (Folders are toggled in the tree, not selected.)
  const handleSelect = (node: WorkspaceItemNode) => {
    // A page that lives inside a notebook opens *in* the notebook's tabbed
    // view (its selection bar), never as a standalone item with a
    // breadcrumb. Redirect to the parent notebook and tell it which tab to
    // activate — via localStorage (so it's right on first mount) and a live
    // event (so an already-open notebook switches tabs immediately).
    const parent = findParent(tree, node.id);
    let target = node;
    if (parent && parent.kind === "container") {
      target = parent;
      try {
        localStorage.setItem(
          `promptly.notebook.activePage.${parent.id}`,
          node.id
        );
      } catch {
        /* private mode / quota — the event below still switches the tab */
      }
      window.dispatchEvent(
        new CustomEvent("promptly:notebook-activate-page", {
          detail: { notebookId: parent.id, pageId: node.id },
        })
      );
    }
    // Automations now render inline in the workspace (rail + top bar stay put),
    // like notes/canvases — the standalone /tasks page is still one click away.
    // Avoid the same item on both sides of a split.
    if (secondary && secondary.id === target.id) setSecondary(null);
    setSettingsOpen(false);
    setDriveOpen(false);
    // The search pane also masks the item pane — clear it too, or a tree
    // click while searching updates the URL but visibly does nothing.
    setSearchOpen(false);
    setSelected(target);
    if (id) recordRecentItem(id, target.id); // feeds the ⌘K "Recent" section
  };

  // Split-screen: open a note/canvas/chat alongside the primary one. Folders
  // can't be split (they only nest); with no primary yet, it just opens
  // normally on the left.
  const handleOpenToSide = (node: WorkspaceItemNode) => {
    if (node.kind === "folder") return;
    if (!selected) {
      setSelected(node);
      return;
    }
    if (selected.id === node.id) return;
    setSecondary(node);
  };

  // Closing the left pane while a split is open promotes the right pane.
  const closePrimary = () => {
    if (secondary) {
      setSelected(secondary);
      setSecondary(null);
    } else {
      setSelected(null);
    }
  };

  const openPreviewFully = (node: WorkspaceItemNode) => {
    setPreviewNode(null);
    handleSelect(node);
  };

  // Mobile create affordances. Only the two interactive kinds can be
  // *started* from a phone (chat + discussion); the richer editors stay
  // desktop-only. These reuse the exact create calls the desktop navigator
  // tree uses, then open the fresh item inline.
  const handleMobileNewDiscussion = async () => {
    if (!id) return;
    try {
      const item = await createItem.mutateAsync({
        kind: "discussion",
        parent_id: null,
      });
      setSelected({
        id: item.id,
        kind: item.kind,
        ref_id: item.ref_id,
        title: item.title,
        icon: item.icon,
        position: item.position,
        indexing_status: item.indexing_status,
        children: [],
      });
    } catch {
      /* surfaced by the axios interceptor as a toast */
    }
  };
  const handleMobileNewChat = async () => {
    if (!id) return;
    const { selectedModelId, selectedProviderId } = useModelStore.getState();
    try {
      const conv = await chatApi.create({
        title: null,
        model_id: workspace?.default_model_id ?? selectedModelId ?? undefined,
        provider_id:
          workspace?.default_provider_id ?? selectedProviderId ?? undefined,
        web_search_mode: "off",
        workspace_id: id,
      });
      await qc.invalidateQueries({ queryKey: ["workspaces", "tree", id] });
      setSelected({
        id: String(conv.id),
        kind: "chat",
        ref_id: String(conv.id),
        title: conv.title ?? "New chat",
        icon: null,
        position: 0,
        indexing_status: null,
        children: [],
      });
    } catch {
      /* surfaced by the axios interceptor as a toast */
    }
  };

  // Mobile: a single-column view. The desktop two-pane layout (navigator
  // rail + main pane + split/drag) can't fit a phone, so mobile gets a
  // tappable item list → full-screen pane. The interactive kinds (chat +
  // discussion) are fully editable here; notes render read-only; heavier
  // editors show a "best on desktop" notice. Clicking an item-link in a note
  // opens it here too.
  if (isMobile) {
    const activeNode = selected;
    const readable = activeNode
      ? MOBILE_READABLE_KINDS.has(activeNode.kind)
      : false;
    // Notes, chats and discussions get the real write permission (same value
    // the desktop path derives from the workspace access role) — notes were
    // read-only on a phone (V9); everything else reads only.
    const mobileCanEdit =
      activeNode &&
      (activeNode.kind === "chat" ||
        activeNode.kind === "discussion" ||
        activeNode.kind === "note")
        ? canEdit && !isArchived
        : false;
    const people = [
      ...(workspace?.owner ? [workspace.owner] : []),
      ...(workspace?.collaborators ?? []),
    ];
    return (
      <ItemPreviewContext.Provider value={(n) => setSelected(n)}>
        <TopNav
          title={
            activeNode
              ? activeNode.title || "Untitled"
              : (workspace?.title ?? "Workspace")
          }
          actions={
            <Button
              variant="ghost"
              leftIcon={<ArrowLeft className="h-4 w-4" />}
              onClick={() =>
                activeNode ? setSelected(null) : navigate("/workspaces")
              }
            >
              Back
            </Button>
          }
        />
        {workspaceError && !workspace ? (
          <WorkspaceLoadError error={workspaceError} onRetry={() => void refetchWorkspace()} />
        ) : isLoading || !workspace ? (
          <div className="flex flex-1 items-center gap-2 px-4 py-6 text-sm text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading workspace…
          </div>
        ) : activeNode?.kind === "task" && activeNode.ref_id ? (
          // An automation's runs, report, pause and Run now work on a phone
          // on its own page (R-154).
          <Navigate to={`/tasks/${activeNode.ref_id}`} replace />
        ) : activeNode ? (
          <section className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {readable && MOBILE_READ_VIEW_KINDS.has(activeNode.kind) && id ? (
              activeNode.kind === "board" ? (
                <MobileBoardView
                  key={activeNode.id}
                  workspaceId={id}
                  boardItemId={activeNode.id}
                  people={people}
                />
              ) : activeNode.kind === "roster" && activeNode.ref_id ? (
                <MobileRosterView
                  key={activeNode.id}
                  workspaceId={id}
                  rosterId={activeNode.ref_id}
                  people={people}
                />
              ) : activeNode.ref_id ? (
                <MobileSheetView
                  key={activeNode.id}
                  workspaceId={id}
                  sheetId={activeNode.ref_id}
                />
              ) : null
            ) : readable ? (
              <WorkspaceItemView
                key={activeNode.id}
                node={activeNode}
                workspaceId={id}
                onOpenItem={(n) => setSelected(n)}
                onClose={() => setSelected(null)}
                canEdit={mobileCanEdit}
              />
            ) : (
              <div className="flex-1 overflow-y-auto px-4 py-10">
                <EmptyState
                  icon={<Monitor className="h-5 w-5" />}
                  title={`${KIND_META[activeNode.kind]?.label ?? "This item"} is best on desktop`}
                  description="This needs the desktop layout — open this workspace on a computer to work on it. Pages, chats, discussions, boards, rosters, sheets and whiteboards (view only) work here."
                  action={
                    <Button variant="primary" onClick={() => setSelected(null)}>
                      Back to items
                    </Button>
                  }
                />
              </div>
            )}
          </section>
        ) : mobileTab === "overview" ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <MobileHomeTabs tab={mobileTab} onChange={setMobileTab} />
            <WorkspaceOverviewPane
              workspaceId={workspace.id}
              title={workspace.title}
              onOpenItem={(n) => setSelected(n)}
              canEdit={canEdit && !isArchived}
            />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <MobileHomeTabs tab={mobileTab} onChange={setMobileTab} />
            {workspace.description && (
              <p className="border-b border-[var(--border)] px-4 py-3 text-sm text-[var(--text-muted)]">
                {workspace.description}
              </p>
            )}
            {canEdit && !isArchived && (
              <div className="flex items-center gap-2 border-b border-[var(--border)] px-4 py-2.5">
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<MessageSquare className="h-4 w-4" />}
                  onClick={handleMobileNewChat}
                  disabled={createItem.isPending}
                >
                  New chat
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<MessagesSquare className="h-4 w-4" />}
                  onClick={handleMobileNewDiscussion}
                  disabled={createItem.isPending}
                >
                  New discussion
                </Button>
              </div>
            )}
            {tree && tree.length > 0 ? (
              <MobileTreeList
                nodes={tree}
                onSelect={(n) => setSelected(n)}
              />
            ) : (
              <div className="px-4 py-10">
                <EmptyState
                  icon={<Layers className="h-5 w-5" />}
                  title="Nothing here yet"
                  description="Start a chat or discussion above, or add pages, boards, and more from the desktop app."
                />
              </div>
            )}
            <p className="px-4 py-4 text-center text-xs text-[var(--text-muted)]">
              Boards, rosters and sheets are read-only on a phone, and
              canvases need a computer.
            </p>
          </div>
        )}
      </ItemPreviewContext.Provider>
    );
  }

  return (
    <ItemPreviewContext.Provider value={handlePreview}>
      <TopNav
        title={workspace?.title ?? "Workspace"}
        titleSize="lg"
        subtitle={
          workspace?.description
            ? workspace.description
            : workspace?.role === "collaborator" && workspace?.shared_by
              ? `Shared by ${workspace.shared_by.username}`
              : undefined
        }
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              leftIcon={<ArrowLeft className="h-4 w-4" />}
              onClick={() => navigate("/workspaces")}
            >
              Back
            </Button>
            <Button
              variant="ghost"
              leftIcon={<Search className="h-4 w-4" />}
              onClick={() => setPaletteOpen(true)}
              title="Search items or ask this workspace (⌘K)"
            >
              <span className="hidden items-center gap-1 sm:inline-flex">
                Ask
                <kbd className="rounded border border-[var(--border)] px-1 text-[10px] text-[var(--text-muted)]">
                  ⌘K
                </kbd>
              </span>
            </Button>
            {/* Admins manage members too, so they get Share (R-180). */}
            {!isArchived && canManage && (
              <Button
                variant="ghost"
                leftIcon={<Share2 className="h-4 w-4" />}
                onClick={() => setShareOpen(true)}
                title="Share this workspace with a teammate"
              >
                {collaboratorCount > 0 ? `Share (${collaboratorCount})` : "Share"}
              </Button>
            )}
            {!isArchived && canEdit && (
              <Button
                variant="ghost"
                leftIcon={<Upload className="h-4 w-4" />}
                onClick={() => setImportOpen(true)}
              >
                Import
              </Button>
            )}
          </div>
        }
      />

      {workspaceError && !workspace ? (
        <WorkspaceLoadError error={workspaceError} onRetry={() => void refetchWorkspace()} />
      ) : isLoading || !workspace ? (
        <div className="flex flex-1 items-center gap-2 px-6 py-6 text-sm text-[var(--text-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading workspace...
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* Left rail — navigator tree */}
          <aside className="flex w-64 shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg)]">
            {treeLoading && !tree ? (
              <div className="flex items-center gap-2 px-4 py-4 text-xs text-[var(--text-muted)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Loading…
              </div>
            ) : (
              <WorkspaceNavigatorTree
                workspaceId={id}
                tree={tree ?? []}
                selectedId={selected?.id ?? null}
                onSelect={handleSelect}
                onOpenToSide={handleOpenToSide}
                canEdit={canEdit && !isArchived}
                onHome={() => {
                  setSettingsOpen(false);
                  setDriveOpen(false);
                  setSearchOpen(false);
                  setSelected(null);
                  setSecondary(null);
                }}
                atHome={!selected && !settingsOpen && !driveOpen && !searchOpen}
                onSettings={() => {
                  setSecondary(null);
                  setDriveOpen(false);
                  setSearchOpen(false);
                  setSettingsOpen(true);
                }}
                atSettings={settingsOpen}
                onDrive={() => {
                  setSecondary(null);
                  setSettingsOpen(false);
                  setSearchOpen(false);
                  setSelected(null);
                  setDriveOpen(true);
                }}
                atDrive={driveOpen}
                onNewTask={
                  canEdit && !isArchived && canAutomate
                    ? () => setTaskChooserOpen(true)
                    : undefined
                }
                onNewMeeting={
                  canEdit && !isArchived
                    ? () => setMeetingOpen(true)
                    : undefined
                }
                isOwner={isOwner && !isArchived}
              />
            )}
          </aside>

          {/* Main pane */}
          <section
            className={
              "flex min-w-0 flex-1 flex-col " +
              (secondary || settingsOpen || driveOpen || searchOpen
                ? "overflow-hidden"
                : "overflow-y-auto")
            }
          >
            {searchOpen ? (
              <WorkspaceSearchPane
                workspaceId={id!}
                onSelectNode={(node) => {
                  setSearchOpen(false);
                  handleSelect(node);
                }}
              />
            ) : driveOpen ? (
              <WorkspaceDrivePane
                workspaceId={id}
                canEdit={canEdit && !isArchived}
              />
            ) : settingsOpen ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)]">
                  <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-2 px-5 py-2.5">
                    <h2 className="truncate text-sm font-semibold text-[var(--text)]">
                      {workspace.title} · Settings
                    </h2>
                    <button
                      type="button"
                      onClick={() => setSettingsOpen(false)}
                      title="Close settings"
                      aria-label="Close settings"
                      className="shrink-0 rounded p-1 text-[var(--text-muted)] transition hover:bg-[var(--hover)] hover:text-[var(--text)]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                <WorkspaceSettingsContent
                  workspace={workspace}
                  isOwner={isOwner}
                  canManage={canManage}
                  onArchive={async () => {
                    const ok = await confirm({
                      title: "Archive workspace",
                      message:
                        "Archive this workspace? It moves to your archived list and can be restored anytime.",
                      confirmLabel: "Archive",
                    });
                    if (ok) archive.mutate(workspace.id);
                  }}
                  onUnarchive={() => unarchive.mutate(workspace.id)}
                  onDelete={() => {
                    setSettingsOpen(false);
                    setDeleteOpen(true);
                  }}
                  archivePending={archive.isPending}
                  unarchivePending={unarchive.isPending}
                />
              </div>
            ) : secondary && selected ? (
              // Split screen — primary on the left, secondary on the right,
              // with a draggable gutter. The chat side defaults narrower
              // (chats cap their own width, so a full half wastes space);
              // ``key`` remounts the split when which-side-is-chat changes
              // so it re-reads the right saved width.
              (() => {
                const chatSide =
                  selected.kind === "chat" && secondary.kind !== "chat"
                    ? "left"
                    : secondary.kind === "chat" && selected.kind !== "chat"
                      ? "right"
                      : "even";
                const defaultLeftFraction =
                  chatSide === "left" ? 0.4 : chatSide === "right" ? 0.6 : 0.5;
                return (
                  <ResizableSplit
                    key={chatSide}
                    storageKey={`promptly.workspaceSplit.${chatSide}`}
                    defaultLeftFraction={defaultLeftFraction}
                    left={
                      <>
                        <SplitPaneHeader
                          title={selected.title}
                          onClose={closePrimary}
                        />
                        <WorkspaceItemView
                          key={selected.id}
                          node={selected}
                          workspaceId={id}
                          onOpenItem={handleSelect}
                          onClose={closePrimary}
                          canEdit={canEdit}
                        />
                      </>
                    }
                    right={
                      <>
                        <SplitPaneHeader
                          title={secondary.title}
                          onClose={() => setSecondary(null)}
                        />
                        <WorkspaceItemView
                          key={secondary.id}
                          node={secondary}
                          workspaceId={id}
                          onOpenItem={handleSelect}
                          onClose={() => setSecondary(null)}
                          canEdit={canEdit}
                        />
                      </>
                    }
                  />
                );
              })()
            ) : (
              <>
                <ItemBreadcrumb
                  tree={tree ?? []}
                  selected={selected}
                  workspaceTitle={workspace.title}
                  onHome={() => {
                    setSelected(null);
                    setSecondary(null);
                  }}
                />
                <WorkspaceMainPane
                key={selected?.id ?? "empty"}
                node={selected}
                workspaceId={id}
                workspaceTitle={workspace.title}
                onOpenItem={handleSelect}
                onCloseNote={() => setSelected(null)}
                isArchived={isArchived}
                isOwner={isOwner}
                hasConversations={(conversations?.length ?? 0) > 0}
                onUnarchive={() => unarchive.mutate(workspace.id)}
                onDissolve={() => bulkRemoveConversations.mutate()}
                dissolvePending={bulkRemoveConversations.isPending}
                collaboratorNames={(workspace.collaborators ?? []).map(
                  (c) => c.username
                )}
                sharedByName={
                  !isOwner ? (workspace.shared_by?.username ?? null) : null
                }
                canEdit={canEdit}
                onOpenSettings={() => {
                  setSecondary(null);
                  setSelected(null);
                  setSettingsOpen(true);
                }}
                onOpenDrive={() => {
                  setSecondary(null);
                  setSelected(null);
                  setSettingsOpen(false);
                  setDriveOpen(true);
                }}
                />
              </>
            )}
          </section>
        </div>
      )}

      <ImportConversationsModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        defaultWorkspaceId={id}
      />

      {workspace && canManage && (
        <ShareWorkspaceDialog
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          workspaceId={workspace.id}
          workspaceTitle={workspace.title}
        />
      )}


      <ConfirmDoubleModal
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={async () => {
          if (!workspace) return;
          // A failed delete used to leave the dialog open with an
          // unhandled rejection (R-182).
          try {
            await remove.mutateAsync(workspace.id);
          } catch (err) {
            toast.error(apiErrorMessage(err, "Couldn't delete the workspace."));
            return;
          }
          setDeleteOpen(false);
          toast.success(`"${workspace.title}" moved to Recently deleted.`);
          navigate("/workspaces");
        }}
        destructive
        pending={remove.isPending}
        firstTitle="Delete this workspace?"
        firstDescription={
          workspace
            ? `"${workspace.title}" moves to Recently deleted (in the Archive tab) and every member loses access. You can restore it for 30 days; after that ${WORKSPACE_DELETE_LOSES} are gone for good. Chats come back to whoever started them, and files stay in their owners' Drive.`
            : ""
        }
        firstConfirmLabel="Continue"
        secondTitle="Delete workspace"
        secondDescription={
          workspace ? `Move "${workspace.title}" to Recently deleted?` : ""
        }
        secondConfirmLabel="Delete workspace"
      />

      <WorkspaceCommandPalette
        workspaceId={id}
        tree={tree ?? []}
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onSelectNode={handleSelect}
      />

      <NewAutomationChooser
        open={taskChooserOpen}
        onClose={() => setTaskChooserOpen(false)}
        onChoose={handleChooseAutomation}
      />

      <TaskFormModal
        open={taskModalOpen}
        workspaceId={id}
        onClose={() => setTaskModalOpen(false)}
        onSaved={(saved) => {
          setTaskModalOpen(false);
          void qc.invalidateQueries({ queryKey: ["workspaces", "tree", id] });
          navigate(`/tasks/${saved.id}`);
        }}
      />

      {id && (
        <MeetingNotesModal
          workspaceId={id}
          open={meetingOpen}
          onClose={() => setMeetingOpen(false)}
          onOpenItem={(itemId) => {
            const node = findNode(tree, itemId);
            if (node) {
              setSettingsOpen(false);
              setDriveOpen(false);
              setSearchOpen(false);
              handleSelect(node);
            }
          }}
        />
      )}

      <ItemPreviewModal
        node={previewNode}
        workspaceId={id}
        canEdit={canEdit && !isArchived}
        onOpenFully={openPreviewFully}
        onClose={() => setPreviewNode(null)}
      />
    </ItemPreviewContext.Provider>
  );
}

// ---------------------------------------------------------------------
// Item preview modal (0148)
// ---------------------------------------------------------------------

/** Icon + label per item kind for the preview modal header. */
const KIND_META: Partial<
  Record<WorkspaceItemNode["kind"], { icon: typeof FileText; label: string }>
> = {
  // Icons must match the navigator rail's NodeIcon / notebookPageIcon so an
  // item shows the same symbol in its title as in the nav.
  note: { icon: FileText, label: "Page" },
  canvas: { icon: Shapes, label: "Canvas" },
  board: { icon: Columns3, label: "Board" },
  sheet: { icon: Table2, label: "Sheet" },
  chat: { icon: MessageSquare, label: "Chat" },
  container: { icon: Layers, label: "Notebook" },
  roster: { icon: CalendarDays, label: "Roster" },
  discussion: { icon: MessagesSquare, label: "Discussion" },
  task: { icon: Clock, label: "Automation" },
};

// Kinds that render usefully on a phone. Notes, chats and discussions are
// fully editable; boards, rosters and sheets get simple read views (V9 —
// they used to be "best on desktop" with nothing to see). Canvases and
// automations still need the desktop layout.
const MOBILE_READABLE_KINDS = new Set<WorkspaceItemNode["kind"]>([
  "note",
  "chat",
  "discussion",
  "board",
  "roster",
  "sheet",
  // Whiteboards open view-only on a phone (Part C §2.4, WP-3.5).
  "canvas",
  "task", // opens its runs page (R-154)
]);
const MOBILE_READ_VIEW_KINDS = new Set<WorkspaceItemNode["kind"]>([
  "board",
  "roster",
  "sheet",
]);

/**
 * Read-only single-column item list for the mobile workspace view. Folders
 * and notebooks render as structural group headers with their children
 * nested; every other item is a tappable row. Kinds that can't render on a
 * phone still tap through (to a "best on desktop" notice) but carry a
 * "Desktop" badge so the limitation is visible up front.
 */
function MobileTreeList({
  nodes,
  onSelect,
  depth = 0,
}: {
  nodes: WorkspaceItemNode[];
  onSelect: (node: WorkspaceItemNode) => void;
  depth?: number;
}) {
  return (
    <ul className="flex flex-col">
      {nodes.map((n) => {
        const isGroup = n.kind === "folder" || n.kind === "container";
        const pad = 12 + depth * 16;
        if (isGroup) {
          return (
            <li key={n.id}>
              <div
                className="flex items-center gap-2 px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]"
                style={{ paddingLeft: pad }}
              >
                <Layers className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{n.title || "Untitled"}</span>
              </div>
              {n.children.length > 0 && (
                <MobileTreeList
                  nodes={n.children}
                  onSelect={onSelect}
                  depth={depth + 1}
                />
              )}
            </li>
          );
        }
        const Icon = KIND_META[n.kind]?.icon ?? FileText;
        const readable = MOBILE_READABLE_KINDS.has(n.kind);
        return (
          <li key={n.id}>
            <button
              type="button"
              onClick={() => onSelect(n)}
              className="flex w-full items-center gap-2.5 border-b border-[var(--border)] px-3 py-3 text-left text-sm transition active:bg-[var(--hover)]"
              style={{ paddingLeft: pad }}
            >
              <Icon className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              <span className="min-w-0 flex-1 truncate text-[var(--text)]">
                {n.title || "Untitled"}
              </span>
              {!readable && (
                <span className="shrink-0 rounded-full bg-[var(--hover)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                  Desktop
                </span>
              )}
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Lightweight modal preview of a workspace item, opened by clicking an
 * ``@``-mention pill in a note or a linked shape on a canvas. Renders the
 * SAME kind-switch (`WorkspaceItemView`) the panes use, so note / canvas /
 * board / sheet / chat all preview. An "Open" button navigates to the item
 * fully (in the main pane); the item stays editable, so this is a quick peek
 * that can become a full open in one click.
 */
function ItemPreviewModal({
  node,
  workspaceId,
  canEdit,
  onOpenFully,
  onClose,
}: {
  node: WorkspaceItemNode | null;
  workspaceId: string;
  canEdit: boolean;
  onOpenFully: (node: WorkspaceItemNode) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!node) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [node, onClose]);

  if (!node) return null;
  const Icon = KIND_META[node.kind]?.icon ?? FileText;
  const kindLabel = KIND_META[node.kind]?.label ?? "Item";

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        aria-label="Close preview"
        onClick={onClose}
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Preview ${node.title || kindLabel}`}
        className="relative flex h-[82vh] w-full max-w-5xl flex-col overflow-hidden rounded-card border border-[var(--border)] bg-[var(--surface)] shadow-xl"
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-4 py-2.5">
          <Icon className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          <span className="truncate text-sm font-semibold text-[var(--text)]">
            {node.title || `Untitled ${kindLabel.toLowerCase()}`}
          </span>
          <span className="shrink-0 rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
            {kindLabel}
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onOpenFully(node)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent-strong)] px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-[var(--accent-strong-hover)]"
            >
              <ArrowUpRight className="h-3.5 w-3.5" />
              Open
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-md p-1.5 text-[var(--text-muted)] transition hover:bg-[var(--hover)] hover:text-[var(--text)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>
        <div className="flex min-h-0 flex-1 flex-col">
          <WorkspaceItemView
            key={node.id}
            node={node}
            workspaceId={workspaceId}
            onOpenItem={onOpenFully}
            onClose={onClose}
            canEdit={canEdit}
          />
        </div>
      </div>
    </div>,
    document.body
  );
}

// ---------------------------------------------------------------------
// Main pane
// ---------------------------------------------------------------------

function WorkspaceMainPane({
  node,
  workspaceId,
  workspaceTitle,
  onOpenItem,
  onCloseNote,
  isArchived,
  isOwner,
  hasConversations,
  onUnarchive,
  onDissolve,
  dissolvePending,
  collaboratorNames,
  sharedByName,
  canEdit,
  onOpenSettings,
  onOpenDrive,
}: {
  node: WorkspaceItemNode | null;
  workspaceId: string;
  workspaceTitle: string;
  onOpenItem: (node: WorkspaceItemNode) => void;
  onCloseNote: () => void;
  isArchived: boolean;
  isOwner: boolean;
  hasConversations: boolean;
  onUnarchive: () => void;
  onDissolve: () => void;
  dissolvePending: boolean;
  collaboratorNames: string[];
  sharedByName: string | null;
  canEdit: boolean;
  /** Opens the workspace settings pane (memory editor lives there). */
  onOpenSettings?: () => void;
  /** Opens the workspace drive (file browser). */
  onOpenDrive?: () => void;
}) {
  if (
    node &&
    (node.kind === "note" ||
      node.kind === "canvas" ||
      node.kind === "chat" ||
      node.kind === "board" ||
      node.kind === "sheet" ||
      node.kind === "container" ||
      node.kind === "roster" ||
      node.kind === "discussion" ||
      node.kind === "task")
  ) {
    return (
      <WorkspaceItemView
        node={node}
        workspaceId={workspaceId}
        onOpenItem={onOpenItem}
        onClose={onCloseNote}
        canEdit={canEdit}
      />
    );
  }

  // No item selected → the workspace overview home (counts + tasks +
  // recent), preceded by any archive/share banners.
  return (
    <div className="w-full">
      <div className="mx-auto w-full max-w-4xl px-6 pt-6 empty:hidden">
      {isArchived && (
        <div className="mb-4 flex items-center justify-between gap-2 rounded-card border border-[var(--border)] bg-[var(--surface)] p-3 text-xs">
          <span className="inline-flex items-center gap-2 text-[var(--text-muted)]">
            <Archive className="h-3.5 w-3.5" />
            This workspace is archived. Unarchive to add new chats and items.
          </span>
          {isOwner && (
            <div className="flex shrink-0 items-center gap-2">
              {hasConversations && (
                <Button
                  variant="ghost"
                  leftIcon={<FolderX className="h-3.5 w-3.5" />}
                  onClick={onDissolve}
                  disabled={dissolvePending}
                  title="Move all chats back to your top-level list"
                >
                  {dissolvePending ? "Moving…" : "Move all chats out"}
                </Button>
              )}
              <Button
                variant="ghost"
                leftIcon={<ArchiveRestore className="h-3.5 w-3.5" />}
                onClick={onUnarchive}
              >
                Unarchive
              </Button>
            </div>
          )}
        </div>
      )}

      {isOwner && collaboratorNames.length > 0 && (
        <div className="mb-4 flex items-center gap-2 rounded-card border border-[var(--border)] bg-[var(--surface)] p-3 text-xs text-[var(--text-muted)]">
          <Users className="h-3.5 w-3.5 shrink-0" />
          <span>
            Shared with{" "}
            <span className="font-medium text-[var(--text)]">
              {collaboratorNames.join(", ")}
            </span>
            . They see its notes, boards, sheets and files, and any chat
            someone shares with the workspace — your other chats stay private
            to you.
          </span>
        </div>
      )}

      {sharedByName && (
        <div
          className={
            "mb-4 flex items-center gap-2 rounded-card border p-3 text-xs " +
            (canEdit
              ? "border-[var(--highlight)] bg-[var(--highlight-soft)] text-[var(--text)]"
              : "border-[var(--warning-border)] bg-[var(--warning-bg)] text-[var(--text)]")
          }
        >
          <Users
            className={
              "h-3.5 w-3.5 shrink-0 " +
              (canEdit ? "text-[var(--accent-text)]" : "text-[var(--warning)]")
            }
          />
          <span>
            {canEdit ? (
              <>
                Shared with you by{" "}
                <span className="font-medium">{sharedByName}</span>. You can add
                and edit its notes, boards and other items. Chats stay private
                to whoever started them until they share them with the
                workspace.
              </>
            ) : (
              <>
                <span className="font-semibold">View-only access</span> — shared
                by <span className="font-medium">{sharedByName}</span>. You can
                read its notes, files and the chats people share with the
                workspace, but not change them.
              </>
            )}
          </span>
        </div>
      )}

      </div>

      <WorkspaceOverviewPane
        workspaceId={workspaceId}
        title={workspaceTitle}
        onOpenItem={onOpenItem}
        canEdit={canEdit && !isArchived}
        onOpenSettings={onOpenSettings}
        onOpenDrive={onOpenDrive}
      />
    </div>
  );
}

/**
 * Two panes side by side with a draggable gutter between them. ``left``
 * gets ``leftFraction`` of the width (clamped 20–80%); the gutter drag
 * updates and persists it under ``storageKey``. ``defaultLeftFraction``
 * seeds the first-ever layout (we narrow the chat side — chats cap their
 * own content width, so a full half is wasted space).
 */
function ResizableSplit({
  storageKey,
  defaultLeftFraction,
  left,
  right,
}: {
  storageKey: string;
  defaultLeftFraction: number;
  left: ReactNode;
  right: ReactNode;
}) {
  const MIN = 0.2;
  const MAX = 0.8;
  const containerRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const fractionRef = useRef(defaultLeftFraction);
  const [fraction, setFraction] = useState<number>(() => {
    const stored = Number(localStorage.getItem(storageKey));
    const f =
      Number.isFinite(stored) && stored >= MIN && stored <= MAX
        ? stored
        : defaultLeftFraction;
    fractionRef.current = f;
    return f;
  });

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!draggingRef.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const next = Math.min(
        MAX,
        Math.max(MIN, (e.clientX - rect.left) / rect.width)
      );
      fractionRef.current = next;
      setFraction(next);
    };
    const onUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      localStorage.setItem(storageKey, String(fractionRef.current));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [storageKey]);

  const startDrag = (e: ReactPointerEvent) => {
    e.preventDefault();
    draggingRef.current = true;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };

  return (
    <div ref={containerRef} className="flex min-h-0 flex-1">
      <div
        className="flex min-w-0 flex-col overflow-hidden"
        style={{ width: `${fraction * 100}%` }}
      >
        {left}
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        onPointerDown={startDrag}
        className="relative w-px shrink-0 cursor-col-resize bg-[var(--border)] hover:bg-[var(--accent,#D97757)]"
      >
        {/* Wider invisible hit area so the 1px gutter is easy to grab. */}
        <div className="absolute inset-y-0 -left-2 -right-2" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">{right}</div>
    </div>
  );
}

/** Thin title bar above each pane in split-screen mode, with a close. */
function SplitPaneHeader({
  title,
  onClose,
}: {
  title: string;
  onClose: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-3 py-1.5">
      <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--text)]">
        {title || "Untitled"}
      </span>
      <button
        type="button"
        onClick={onClose}
        title="Close this pane"
        aria-label="Close pane"
        className="shrink-0 rounded p-1 text-[var(--text-muted)] transition hover:bg-[var(--hover)] hover:text-[var(--text)]"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/**
 * Renders a single workspace item (note / canvas / chat). Pulled out of
 * ``WorkspaceMainPane`` so the same renderer drives both the primary pane
 * and the split-screen secondary pane.
 */
function WorkspaceItemView({
  node,
  workspaceId,
  onOpenItem,
  onClose,
  canEdit,
  embeddedInNotebook = false,
}: {
  node: WorkspaceItemNode;
  workspaceId: string;
  onOpenItem: (node: WorkspaceItemNode) => void;
  onClose: () => void;
  canEdit: boolean;
  /** True when rendered as a notebook page — suppresses chrome (e.g. the
   *  chat's "Back to workspace" bar) that the notebook tab strip replaces. */
  embeddedInNotebook?: boolean;
}) {
  if (node.kind === "note") {
    return (
      <WorkspaceNotePane
        node={node}
        workspaceId={workspaceId}
        onClose={onClose}
        onOpenItem={onOpenItem}
        canEdit={canEdit}
      />
    );
  }
  if (node.kind === "canvas") {
    return (
      <WithComments workspaceId={workspaceId} itemId={node.id} canEdit={canEdit}>
        <WorkspaceCanvasPaneFrame
          node={node}
          workspaceId={workspaceId}
          canEdit={canEdit}
          onOpenItem={onOpenItem}
        />
      </WithComments>
    );
  }
  if (node.kind === "sheet" && node.ref_id) {
    return (
      <Suspense
        fallback={
          <div className="flex flex-1 items-center justify-center px-6 py-10 text-sm text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading sheet…
            </span>
          </div>
        }
      >
        <WithComments workspaceId={workspaceId} itemId={node.id} canEdit={canEdit}>
          <WorkspaceSheetPane
            workspaceId={workspaceId}
            sheetId={node.ref_id}
            canEdit={canEdit}
            node={node}
          />
        </WithComments>
      </Suspense>
    );
  }
  if (node.kind === "chat" && node.ref_id) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <ChatPage
          embedded
          embeddedConversationId={node.ref_id}
          onExitToWorkspace={onClose}
          hideWorkspaceBar={embeddedInNotebook}
        />
      </div>
    );
  }
  if (node.kind === "board") {
    return (
      <WorkspaceBoardPane
        workspaceId={workspaceId}
        boardItemId={node.id}
        canEdit={canEdit}
        onOpenItem={onOpenItem}
      />
    );
  }
  if (node.kind === "roster" && node.ref_id) {
    return (
      <WorkspaceRosterPane
        workspaceId={workspaceId}
        rosterId={node.ref_id}
        node={node}
        canEdit={canEdit}
      />
    );
  }
  if (node.kind === "discussion") {
    return (
      <WorkspaceDiscussionPane
        workspaceId={workspaceId}
        node={node}
        canEdit={canEdit}
      />
    );
  }
  if (node.kind === "container") {
    return (
      <WorkspaceNotebookPane
        node={node}
        workspaceId={workspaceId}
        canEdit={canEdit}
        onOpenItem={onOpenItem}
      />
    );
  }
  if (node.kind === "task" && node.ref_id) {
    return (
      <WorkspaceAutomationPane
        taskId={node.ref_id}
        workspaceId={workspaceId}
        node={node}
        canEdit={canEdit}
      />
    );
  }
  return null;
}

/**
 * Renders a selected note in the main pane by fetching its backing Drive
 * Document and reusing the existing collaborative editor.
 *
 * The editor is a full-screen portal modal (``DocumentEditorModal``). Per
 * the MVP brief, rendering it on select is the accepted reuse path — it
 * carries the entire TipTap + Yjs collab stack with zero re-plumbing.
 * While the file loads we show a placeholder so the pane isn't blank.
 */
function WorkspaceNotePane({
  node,
  workspaceId,
  onClose,
  onOpenItem,
  canEdit,
}: {
  node: WorkspaceItemNode;
  workspaceId: string;
  onClose: () => void;
  onOpenItem: (node: WorkspaceItemNode) => void;
  canEdit: boolean;
}) {
  const [file, setFile] = useState<FileItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const updateItem = useUpdateWorkspaceItem(workspaceId);
  // Track the title we last reflected into the tree so repeated content
  // saves (which also fire onFileUpdated) don't re-PATCH on every keystroke.
  const syncedTitleRef = useRef(node.title);

  // Renaming a note in the editor renames its Drive file but not the
  // navigator item — keep the rail label in lockstep by syncing the item
  // title (extension stripped) whenever the document's name changes.
  const syncNoteTitle = useCallback(
    (f: FileItem) => {
      if (!canEdit) return;
      const name = stripDocExt(f.filename).trim();
      if (name && name !== syncedTitleRef.current) {
        syncedTitleRef.current = name;
        updateItem.mutate({ itemId: node.id, payload: { title: name } });
      }
    },
    [node.id, canEdit, updateItem]
  );

  // Workspace tree → flat list of linkable targets for the ``[[``
  // autocomplete + click-to-open title lookup. Folders aren't linkable.
  const { data: tree } = useWorkspaceTree(workspaceId);
  const linkables = useMemo(() => collectLinkables(tree ?? []), [tree]);

  const itemTargets = useCallback(
    (q: string): WikiTarget[] =>
      linkables
        .filter((n) => n.id !== node.id)
        .filter((n) => !q || n.title.toLowerCase().includes(q))
        .slice(0, 8)
        .map((n) => ({
          id: n.id,
          kind: n.kind,
          refId: n.ref_id,
          title: n.title,
          workspaceId,
        })),
    [linkables, node.id, workspaceId]
  );

  const wikiItems = useCallback(
    async (query: string): Promise<WikiTarget[]> =>
      itemTargets(query.trim().toLowerCase()),
    [itemTargets]
  );

  // ``@`` also offers workspace people and date shortcuts (Notion-style),
  // discriminated by ``kind`` — people insert an @mention chip, dates drop
  // a formatted date, items link as before.
  const { data: ws } = useWorkspace(workspaceId);
  const members = useMemo(() => {
    const rows = [ws?.owner, ...(ws?.collaborators ?? [])].filter(
      (p): p is NonNullable<typeof p> => Boolean(p)
    );
    const seen = new Set<string>();
    return rows.filter((p) =>
      seen.has(p.user_id) ? false : (seen.add(p.user_id), true)
    );
  }, [ws]);

  const wikiMentions = useCallback(
    async (query: string): Promise<WikiTarget[]> => {
      const q = query.trim().toLowerCase();
      const people: WikiTarget[] = members
        .filter((m) => !q || m.username.toLowerCase().includes(q))
        .slice(0, 6)
        .map((m) => ({
          id: m.user_id,
          kind: "person",
          refId: null,
          title: m.username,
          workspaceId,
        }));

      const fmt = (d: Date) =>
        d.toLocaleDateString(undefined, {
          weekday: "short",
          month: "short",
          day: "numeric",
          year: "numeric",
        });
      const dayFrom = (offset: number) => {
        const d = new Date();
        d.setDate(d.getDate() + offset);
        return d;
      };
      const dates: WikiTarget[] = [
        { label: "Today", offset: 0 },
        { label: "Tomorrow", offset: 1 },
        { label: "Yesterday", offset: -1 },
        { label: "Next week", offset: 7 },
      ]
        .filter(
          ({ label }) =>
            !q || label.toLowerCase().includes(q) || "date".includes(q)
        )
        .map(({ label, offset }) => ({
          id: `date-${label}`,
          kind: "date",
          refId: null,
          title: label,
          workspaceId,
          insertText: fmt(dayFrom(offset)),
        }));

      return [...people, ...itemTargets(q), ...dates];
    },
    [members, itemTargets, workspaceId]
  );

  const wikiLink = useMemo(
    () => ({ items: wikiItems, mentions: wikiMentions }),
    [wikiItems, wikiMentions]
  );

  // Clicking an item link (a ``@``-mention pill or a ``[[`` wiki-link) opens
  // the item in the preview modal when a handler is available, falling back to
  // opening it fully otherwise.
  const preview = useItemPreview();
  const handleEditorClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const anchor = (e.target as HTMLElement | null)?.closest("a");
      if (!anchor) return;
      const parsed = parseWikiHref(anchor.getAttribute("href"));
      if (!parsed) return;
      e.preventDefault();
      e.stopPropagation();
      const known = linkables.find((n) => n.id === parsed.item);
      const target =
        known ?? {
          id: parsed.item,
          kind: parsed.kind as WorkspaceItemNode["kind"],
          ref_id: parsed.ref,
          title: "",
          icon: null,
          position: 0,
          indexing_status: null,
          children: [],
        };
      (preview ?? onOpenItem)(target);
    },
    [linkables, onOpenItem, preview]
  );

  // Deep citation (4.2): a citation/search hit that opened this note may
  // have left a pending text anchor. Content arrives async over collab,
  // so retry briefly until the passage exists in the DOM, then scroll +
  // flash it.
  const paneRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!node.ref_id) return;
    const refId = node.ref_id;
    let timer: number | null = null;

    const attempt = () => {
      // Peek (not consume): StrictMode double-mounts effects in dev, and
      // a destructive read on the first mount leaves the remount with
      // nothing. The anchor clears only on success or timeout.
      const quote = peekPendingHighlight(refId);
      if (!quote) return;
      let attempts = 0;
      if (timer !== null) window.clearInterval(timer);
      timer = window.setInterval(() => {
        attempts += 1;
        const container = paneRef.current?.querySelector<HTMLElement>(
          ".ProseMirror"
        );
        if (container && scrollToQuote(container, quote)) {
          clearPendingHighlight(refId);
          if (timer !== null) window.clearInterval(timer);
          timer = null;
        } else if (attempts > 15) {
          clearPendingHighlight(refId); // never matched — give up quietly
          if (timer !== null) window.clearInterval(timer);
          timer = null;
        }
      }, 400);
    };

    attempt(); // freshly-opened note: anchor was set before mount
    // Already-open note: a citation for it fires the push channel.
    const unsubscribe = onPendingHighlight((forRef) => {
      if (forRef === refId) attempt();
    });
    return () => {
      unsubscribe();
      if (timer !== null) window.clearInterval(timer);
    };
  }, [node.id, node.ref_id]);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setFile(null);
    syncedTitleRef.current = node.title;
    if (!node.ref_id) {
      setError("This page has no underlying document.");
      return;
    }
    filesApi
      .getFile(node.ref_id)
      .then((f) => {
        if (cancelled) return;
        setFile(f);
        syncNoteTitle(f);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(apiErrorMessage(err, "Couldn't open this page."));
      });
    return () => {
      cancelled = true;
    };
  }, [node.id, node.ref_id]);

  if (error) {
    return <ErrorState>{error}</ErrorState>;
  }

  if (!file) {
    return (
      <div className="flex flex-1 items-center justify-center px-6 py-10 text-sm text-[var(--text-muted)]">
        <span className="inline-flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          Opening “{node.title || "page"}”…
        </span>
      </div>
    );
  }

  return (
    <div ref={paneRef} className="relative flex min-h-0 flex-1 flex-col">
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events */}
      <div
        className="flex min-h-0 flex-1 flex-col"
        onClickCapture={handleEditorClick}
      >
        <DocumentEditorModal
          file={file}
          inline
          onClose={onClose}
          onFileUpdated={(f) => {
            setFile(f);
            syncNoteTitle(f);
          }}
          wikiLink={wikiLink}
          // Drive won't rename a workspace's files — the title renames the
          // item, which renames its note file too (R-218).
          onRenameTitle={async (title) => {
            await updateItem.mutateAsync({ itemId: node.id, payload: { title } });
            syncedTitleRef.current = title;
          }}
          // Match the shared ItemPaneHeader's left cluster: note kind-icon
          // + the ⚡ workspace-context toggle canvas/sheet/board all show.
          titleIcon={
            <StickyNote className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          }
          titleAdornment={
            <ItemContextToggle
              workspaceId={workspaceId}
              itemId={node.id}
              canEdit={canEdit}
            />
          }
        />
      </div>
      <BacklinksPanel
        workspaceId={workspaceId}
        itemId={node.id}
        onOpenItem={onOpenItem}
      />
      <LinkedSection
        thing={{ kind: "witem", id: node.id }}
        readOnly={!canEdit}
        className="max-h-60 shrink-0 overflow-y-auto border-t border-[var(--border)] bg-[var(--surface)] px-4 py-2"
      />
      {/* Note comments live in the editor now, anchored in the text
          (WP-4.5, R-227) — the Comments button in its header. */}
    </div>
  );
}

/** Kinds a notebook page can be. */
type NotebookPageKind =
  | "note"
  | "sheet"
  | "canvas"
  | "board"
  | "chat"
  | "roster";

const NOTEBOOK_ADD_KINDS: { kind: NotebookPageKind; label: string }[] = [
  { kind: "note", label: "Page" },
  { kind: "sheet", label: "Sheet" },
  { kind: "canvas", label: "Canvas" },
  { kind: "board", label: "Board" },
  { kind: "roster", label: "Roster" },
  { kind: "chat", label: "Chat" },
];

function notebookPageIcon(kind: string) {
  switch (kind) {
    case "sheet":
      return Table2;
    case "canvas":
      return Shapes;
    case "board":
      return Columns3;
    case "chat":
      return MessageSquare;
    case "roster":
      return CalendarDays;
    default:
      return FileText;
  }
}

/** Per-kind pastel tile for a notebook page's tab — mirrors the navigator
 *  rail's NodeIcon tiles so the tab strip reads with the same visual
 *  language (pastel symbol + accent selection) as the sidebar. */
const PAGE_TILE: Record<string, { tile: string; ink: string }> = {
  note: { tile: "bg-[rgba(245,158,11,0.16)]", ink: "text-[#F59E0B]" },
  canvas: { tile: "bg-[rgba(59,130,246,0.16)]", ink: "text-[#3B82F6]" },
  board: { tile: "bg-[rgba(16,185,129,0.16)]", ink: "text-[#10B981]" },
  sheet: { tile: "bg-[rgba(236,72,153,0.16)]", ink: "text-[#EC4899]" },
  chat: { tile: "bg-[rgba(217,119,87,0.16)]", ink: "text-[#D97757]" },
  roster: { tile: "bg-[rgba(21,154,168,0.16)]", ink: "text-[#159AA8]" },
};

/** Recursive lookup of a tree node by id (the selected snapshot can go stale
 *  after pages are added; panes re-derive from the live tree with this). */
function findNodeById(
  nodes: WorkspaceItemNode[],
  id: string
): WorkspaceItemNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    const found = findNodeById(n.children, id);
    if (found) return found;
  }
  return null;
}

/**
 * A Notebook: a container whose child items render as a tab strip. Each tab
 * dispatches to the normal per-kind pane (note / sheet / canvas / board), so a
 * single notebook can hold a mix of everything. Pages are real child items —
 * created, renamed, and deleted through the same item API as the tree — so
 * RAG, collab, and delete all work per-page with no special plumbing.
 */
function WorkspaceNotebookPane({
  node,
  workspaceId,
  canEdit,
  onOpenItem,
}: {
  node: WorkspaceItemNode;
  workspaceId: string;
  canEdit: boolean;
  onOpenItem: (node: WorkspaceItemNode) => void;
}) {
  // Read the live tree so newly added / renamed / deleted pages appear — the
  // ``node`` passed down is a snapshot taken when the notebook was selected.
  const { data: tree } = useWorkspaceTree(workspaceId);
  const container = useMemo(
    () => findNodeById(tree ?? [], node.id) ?? node,
    [tree, node]
  );
  const pages = container.children ?? [];

  const create = useCreateWorkspaceItem(workspaceId);
  const updateItem = useUpdateWorkspaceItem(workspaceId);
  const del = useDeleteWorkspaceItem(workspaceId);
  const setContext = useSetItemContext(workspaceId);
  const move = useMoveWorkspaceItem(workspaceId);

  // Remember which page was open, keyed by notebook id, so a refresh restores
  // it instead of snapping back to the first page.
  const activeKey = `promptly.notebook.activePage.${node.id}`;
  const [activeId, setActiveId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(activeKey);
    } catch {
      return null;
    }
  });
  useEffect(() => {
    // Don't clobber the restored id while the tree is still loading (pages are
    // momentarily empty on first render); only reconcile once we have pages.
    if (pages.length === 0) return;
    setActiveId((cur) =>
      cur && pages.some((p) => p.id === cur) ? cur : pages[0].id
    );
  }, [pages]);
  useEffect(() => {
    try {
      if (activeId) localStorage.setItem(activeKey, activeId);
    } catch {
      /* ignore quota / private-mode errors */
    }
  }, [activeId, activeKey]);

  // Clicking one of this notebook's pages in the rail fires this event so an
  // already-open notebook jumps to that tab (a fresh mount reads localStorage
  // above instead). Scoped to our own notebook id.
  useEffect(() => {
    const onActivate = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        notebookId: string;
        pageId: string;
      };
      if (detail?.notebookId === node.id) setActiveId(detail.pageId);
    };
    window.addEventListener("promptly:notebook-activate-page", onActivate);
    return () =>
      window.removeEventListener(
        "promptly:notebook-activate-page",
        onActivate
      );
  }, [node.id]);

  const active = pages.find((p) => p.id === activeId) ?? null;

  const addPage = useCallback(
    async (kind: NotebookPageKind) => {
      try {
        const item = await create.mutateAsync({ kind, parent_id: node.id });
        setActiveId(item.id);
      } catch {
        // Surfaced by the mutation error toast.
      }
    },
    [create, node.id]
  );

  const deletePage = useCallback(
    async (pageId: string) => {
      const ok = await confirm({
        title: "Delete page",
        message: "Permanently delete this page?",
        confirmLabel: "Delete",
        danger: true,
      });
      if (!ok) return;
      const remaining = pages.filter((p) => p.id !== pageId);
      del.mutate(pageId, {
        onSuccess: () => {
          if (activeId === pageId) setActiveId(remaining[0]?.id ?? null);
        },
      });
    },
    [pages, activeId, del]
  );

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <NotebookTabs
        pages={pages}
        activeId={activeId}
        canEdit={canEdit}
        adding={create.isPending}
        onSelect={setActiveId}
        onAdd={addPage}
        onRename={(pageId, title) =>
          updateItem.mutate({ itemId: pageId, payload: { title } })
        }
        onDelete={deletePage}
        onToggleContext={(pageId, enabled) =>
          setContext.mutate({ itemId: pageId, enabled })
        }
        onReorder={(pageId, position) =>
          move.mutate({
            itemId: pageId,
            payload: { parent_id: node.id, position },
          })
        }
      />
      <div className="flex min-h-0 flex-1 flex-col">
        {active ? (
          <WorkspaceItemView
            key={active.id}
            node={active}
            workspaceId={workspaceId}
            onOpenItem={onOpenItem}
            onClose={() => {}}
            canEdit={canEdit}
            embeddedInNotebook
          />
        ) : (
          <NotebookEmptyState
            canEdit={canEdit}
            adding={create.isPending}
            onAdd={addPage}
          />
        )}
      </div>
    </div>
  );
}

function NotebookEmptyState({
  canEdit,
  adding,
  onAdd,
}: {
  canEdit: boolean;
  adding: boolean;
  onAdd: (kind: NotebookPageKind) => void;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
      <Layers className="h-8 w-8 text-[var(--text-muted)]" />
      <div className="text-sm text-[var(--text-muted)]">
        This notebook is empty.
        {canEdit ? " Add its first page:" : ""}
      </div>
      {canEdit && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          {NOTEBOOK_ADD_KINDS.map(({ kind, label }) => {
            const Icon = notebookPageIcon(kind);
            return (
              <button
                key={kind}
                type="button"
                disabled={adding}
                onClick={() => onAdd(kind)}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--text)] transition hover:bg-[var(--surface-hover)] disabled:opacity-50"
              >
                <Icon className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                {label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** A single sortable notebook tab. Wraps the page in dnd-kit's ``useSortable``
 *  so the strip reorders with the same smooth animation as the navigator rail;
 *  a small drag-activation distance keeps plain clicks (open / rename / toggle)
 *  working. While renaming, drag is disabled and the tab becomes an input. */
function SortableTab({
  page,
  active,
  canEdit,
  canDelete,
  renaming,
  draftTitle,
  onDraftChange,
  onCommitRename,
  onCancelRename,
  onStartRename,
  onSelect,
  onToggleContext,
  onDelete,
}: {
  page: WorkspaceItemNode;
  active: boolean;
  canEdit: boolean;
  canDelete: boolean;
  renaming: boolean;
  draftTitle: string;
  onDraftChange: (v: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onStartRename: () => void;
  onSelect: () => void;
  onToggleContext: (enabled: boolean) => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: page.id, disabled: !canEdit || renaming });
  const style = { transform: CSS.Transform.toString(transform), transition };
  const Icon = notebookPageIcon(page.kind);
  const { tile, ink } = PAGE_TILE[page.kind] ?? PAGE_TILE.note;
  const contextOn = page.context_enabled !== false;

  if (renaming) {
    return (
      <input
        ref={setNodeRef}
        style={style}
        autoFocus
        value={draftTitle}
        onChange={(e) => onDraftChange(e.target.value)}
        onBlur={onCommitRename}
        onKeyDown={(e) => {
          if (e.key === "Enter") onCommitRename();
          if (e.key === "Escape") onCancelRename();
        }}
        className="min-w-[6rem] rounded-md border border-[var(--highlight)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--text)] outline-none"
      />
    );
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      className={cn(
        "group relative inline-flex shrink-0 items-center gap-1.5 rounded-md py-1 pl-2.5 pr-2 text-xs",
        canEdit && "cursor-grab active:cursor-grabbing",
        isDragging && "z-10 opacity-60 shadow-md",
        // Match the navigator rail's selected row: a neutral filled background
        // with the accent reserved for the left indicator bar + pastel tile.
        active
          ? "bg-[var(--hover-strong)] font-semibold text-[var(--text)]"
          : "font-medium text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)]"
      )}
    >
      {active && (
        <span
          aria-hidden
          className="pointer-events-none absolute left-0 top-1/2 h-4 w-[2.5px] -translate-y-1/2 rounded-r-full bg-[var(--accent-strong)]"
        />
      )}
      <button
        type="button"
        onClick={onSelect}
        onDoubleClick={() => {
          if (canEdit) onStartRename();
        }}
        className="inline-flex max-w-[12rem] items-center gap-1.5 truncate"
        title={
          canEdit
            ? "Click to open · double-click to rename · drag to reorder"
            : page.title
        }
      >
        <span
          className={cn(
            "grid h-5 w-5 shrink-0 place-items-center rounded-md",
            tile
          )}
        >
          <Icon className={cn("h-3 w-3", ink)} />
        </span>
        <span className="truncate">{page.title || "Untitled"}</span>
      </button>
      {canEdit && (
        <button
          type="button"
          onClick={() => onToggleContext(!contextOn)}
          className={cn(
            "transition",
            contextOn
              ? "text-[var(--accent-text)]"
              : "text-[var(--text-muted)] opacity-0 group-hover:opacity-100"
          )}
          aria-label={
            contextOn
              ? "Used as workspace context — click to exclude"
              : "Excluded from workspace context — click to include"
          }
          title={
            contextOn
              ? "Used as workspace context (click to exclude)"
              : "Excluded from workspace context (click to include)"
          }
        >
          {contextOn ? (
            <Zap className="h-3 w-3" />
          ) : (
            <ZapOff className="h-3 w-3" />
          )}
        </button>
      )}
      {canEdit && canDelete && (
        <button
          type="button"
          onClick={onDelete}
          className="opacity-0 transition group-hover:opacity-100"
          aria-label="Delete page"
          title="Delete page"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}

/**
 * Tab strip for a Notebook's pages (child items). The scrollable tab list is
 * isolated in its own ``overflow-x-auto`` container so the "+" add menu — a
 * sibling outside that container — is never clipped.
 */
function NotebookTabs({
  pages,
  activeId,
  canEdit,
  adding,
  onSelect,
  onAdd,
  onRename,
  onDelete,
  onToggleContext,
  onReorder,
}: {
  pages: WorkspaceItemNode[];
  activeId: string | null;
  canEdit: boolean;
  adding: boolean;
  onSelect: (id: string) => void;
  onAdd: (kind: NotebookPageKind) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
  onToggleContext: (id: string, enabled: boolean) => void;
  onReorder: (id: string, position: number) => void;
}) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [addOpen, setAddOpen] = useState(false);

  // dnd-kit horizontal sortable — smooth animated reordering that matches the
  // navigator rail. A small activation distance means a plain click still
  // opens / renames / toggles a tab instead of starting a drag.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } })
  );
  const pageIds = useMemo(() => pages.map((p) => p.id), [pages]);

  if (pages.length === 0 && !canEdit) return null;

  const commitRename = (id: string) => {
    const next = draftTitle.trim();
    const cur = pages.find((p) => p.id === id)?.title ?? "";
    if (next && next !== cur) onRename(id, next);
    setRenamingId(null);
  };

  const pick = (kind: NotebookPageKind) => {
    setAddOpen(false);
    onAdd(kind);
  };

  // Reorder via a float midpoint between the dropped tab's new neighbours — the
  // same no-renumber scheme the navigator rail uses.
  const handleDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIndex = pages.findIndex((p) => p.id === active.id);
    const newIndex = pages.findIndex((p) => p.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const reordered = arrayMove(pages, oldIndex, newIndex);
    const at = reordered.findIndex((p) => p.id === active.id);
    const prev = reordered[at - 1];
    const next = reordered[at + 1];
    let pos: number;
    if (prev && next) pos = (prev.position + next.position) / 2;
    else if (prev) pos = prev.position + 1;
    else if (next) pos = next.position - 1;
    else return;
    onReorder(active.id as string, pos);
  };

  return (
    <div className="flex items-center gap-1 border-b border-[var(--border)] px-2 py-1">
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={pageIds}
            strategy={horizontalListSortingStrategy}
          >
            {pages.map((p) => (
              <SortableTab
                key={p.id}
                page={p}
                active={p.id === activeId}
                canEdit={canEdit}
                canDelete={pages.length > 1}
                renaming={renamingId === p.id}
                draftTitle={draftTitle}
                onDraftChange={setDraftTitle}
                onCommitRename={() => commitRename(p.id)}
                onCancelRename={() => setRenamingId(null)}
                onStartRename={() => {
                  setDraftTitle(p.title);
                  setRenamingId(p.id);
                }}
                onSelect={() => onSelect(p.id)}
                onToggleContext={(enabled) => onToggleContext(p.id, enabled)}
                onDelete={() => onDelete(p.id)}
              />
            ))}
          </SortableContext>
        </DndContext>
      </div>
      {canEdit && (
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setAddOpen((o) => !o)}
            disabled={adding}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[var(--text-muted)] transition hover:bg-[var(--hover)] hover:text-[var(--text)] disabled:opacity-50 "
            title="Add a page"
            aria-haspopup="menu"
            aria-expanded={addOpen}
          >
            {adding ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Plus className="h-3 w-3" />
            )}
            <span>Page</span>
          </button>
          {addOpen && (
            <>
              {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events */}
              <div
                className="fixed inset-0 z-10"
                onClick={() => setAddOpen(false)}
              />
              <div
                role="menu"
                className="absolute right-0 top-full z-20 mt-1 min-w-[10rem] overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface)] py-1 shadow-lg"
              >
                {NOTEBOOK_ADD_KINDS.map(({ kind, label }) => {
                  const Icon = notebookPageIcon(kind);
                  return (
                    <button
                      key={kind}
                      type="button"
                      role="menuitem"
                      onClick={() => pick(kind)}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-[var(--text)] transition hover:bg-[var(--hover)] "
                    >
                      <Icon className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      {label}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Flatten the workspace tree into the set of wiki-linkable items
 *  (everything but folders). Used for ``[[`` autocomplete + click-to-open
 *  title resolution. */
/** A note's rail title is its Drive filename without the document
 *  extension — matches how the backend derives the note title. */
function stripDocExt(name: string): string {
  return name.replace(/\.(html?|md)$/i, "");
}

/** Wayfinding for nested items: "Workspace › Folder › Sub › Item".
 *  Renders nothing for root-level items (the top nav already names the
 *  workspace — a one-segment breadcrumb is noise). Folder segments are
 *  static labels (folders have no pane to open); the workspace segment
 *  jumps home. */
function ItemBreadcrumb({
  tree,
  selected,
  workspaceTitle,
  onHome,
}: {
  tree: WorkspaceItemNode[];
  selected: WorkspaceItemNode | null;
  workspaceTitle: string;
  onHome: () => void;
}) {
  if (!selected) return null;
  const trail = findTrail(tree, selected.id);
  // Only worth showing when the item actually sits inside a folder/notebook.
  if (!trail || trail.length < 2) return null;
  const ancestors = trail.slice(0, -1);
  const leaf = trail[trail.length - 1];
  return (
    <nav
      aria-label="Item location"
      className="flex shrink-0 items-center gap-1 overflow-hidden border-b border-[var(--border)] bg-[var(--bg)] px-4 py-1.5 text-xs text-[var(--text-muted)]"
    >
      <button
        type="button"
        onClick={onHome}
        className="shrink-0 rounded px-1 py-0.5 font-medium transition hover:bg-[var(--hover)] hover:text-[var(--text)]"
        title="Workspace home"
      >
        {workspaceTitle}
      </button>
      {ancestors.map((n) => (
        <span key={n.id} className="flex min-w-0 items-center gap-1">
          <ChevronRight className="h-3 w-3 shrink-0" aria-hidden />
          <span className="truncate">{n.title || "Untitled"}</span>
        </span>
      ))}
      <span className="flex min-w-0 items-center gap-1">
        <ChevronRight className="h-3 w-3 shrink-0" aria-hidden />
        <span className="truncate font-medium text-[var(--text)]">
          {leaf.title || "Untitled"}
        </span>
      </span>
    </nav>
  );
}

/** Depth-first path from the tree root to ``id`` (inclusive), or null. */
function findTrail(
  nodes: WorkspaceItemNode[],
  id: string
): WorkspaceItemNode[] | null {
  for (const n of nodes) {
    if (n.id === id) return [n];
    const sub = findTrail(n.children, id);
    if (sub) return [n, ...sub];
  }
  return null;
}

function collectLinkables(nodes: WorkspaceItemNode[]): WorkspaceItemNode[] {
  const out: WorkspaceItemNode[] = [];
  const walk = (list: WorkspaceItemNode[]) => {
    for (const n of list) {
      if (n.kind === "folder") {
        walk(n.children);
      } else {
        out.push(n);
        if (n.children.length) walk(n.children);
      }
    }
  };
  walk(nodes);
  return out;
}

/** "Linked from" strip below a note — lists the notes that wiki-link to
 *  it. Hidden entirely when there are no backlinks so it stays
 *  unobtrusive. Each row opens its source note inline. */
function BacklinksPanel({
  workspaceId,
  itemId,
  onOpenItem,
}: {
  workspaceId: string;
  itemId: string;
  onOpenItem: (node: WorkspaceItemNode) => void;
}) {
  const { data: backlinks } = useItemBacklinks(workspaceId, itemId);
  if (!backlinks || backlinks.length === 0) return null;
  return (
    <div className="shrink-0 border-t border-[var(--border)] bg-[var(--surface)] px-4 py-2">
      <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        <Link2 className="h-3 w-3" />
        Linked from ({backlinks.length})
      </div>
      <div className="flex flex-wrap gap-1.5">
        {backlinks.map((b) => (
          <button
            key={b.id}
            type="button"
            onClick={() => onOpenItem(b)}
            className="inline-flex max-w-xs items-center gap-1.5 truncate rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs text-[var(--text)] transition hover:bg-[color-mix(in_srgb,var(--text)_7%,transparent)]"
            title={b.title || "Untitled"}
          >
            <FileText className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            <span className="truncate">{b.title || "Untitled"}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Embedding-nearest neighbours of the open note (Batch 4.5) — the
 *  knowledge-graph-without-discipline strip. Hidden when embeddings are
 *  off or nothing clears the relevance floor. */
/**
 * Inline frame for a selected canvas item. Unlike the note pane (which
 * pops the document editor as a modal), the canvas renders a real inline
 * editor — Excalidraw fills this positioned, full-height container.
 *
 * The canvas item's ``ref_id`` is the canvas id the collab room + token
 * endpoints key off. Viewers (no edit access) get a read-only board.
 */
function WorkspaceCanvasPaneFrame({
  node,
  workspaceId,
  canEdit,
  onOpenItem,
}: {
  node: WorkspaceItemNode;
  workspaceId: string;
  canEdit: boolean;
  onOpenItem?: (node: WorkspaceItemNode) => void;
}) {
  if (!node.ref_id) {
    return <ErrorState>This canvas has no underlying board.</ErrorState>;
  }
  return (
    // ``min-h-0`` lets this flex child shrink so the absolutely-positioned
    // Excalidraw surface gets a real height inside the scrolling main pane.
    <div className="relative flex min-h-0 flex-1 flex-col">
      <Suspense
        fallback={
          <div className="flex flex-1 items-center justify-center text-sm text-[var(--text-muted)]">
            Loading canvas…
          </div>
        }
      >
        <WorkspaceCanvasPane
          canvasId={node.ref_id}
          readOnly={!canEdit}
          header={{ workspaceId, node }}
          workspaceId={workspaceId}
          onOpenItem={onOpenItem}
        />
      </Suspense>
    </div>
  );
}


/** The workspace couldn't load: gone or no access (404), or a failure.
 *  It used to spin "Loading workspace…" forever (R-182). */
function WorkspaceLoadError({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  const status = (error as { response?: { status?: number } })?.response?.status;
  const gone = status === 404 || status === 403;
  return (
    <ErrorState tone={gone ? "info" : "danger"}>
      {gone ? (
        <>
          You no longer have access to this workspace — it may have been
          deleted, or you were removed from it.{" "}
        </>
      ) : (
        <>
          Couldn&apos;t load this workspace.{" "}
          <button type="button" className="font-medium underline" onClick={onRetry}>
            Try again
          </button>{" "}
          or{" "}
        </>
      )}
      <Link to="/workspaces" className="font-medium underline">
        {gone ? "Back to your workspaces" : "go back to your workspaces"}
      </Link>
      .
    </ErrorState>
  );
}

/** Items / Overview switch on the phone's workspace home (V9). */
function MobileHomeTabs({
  tab,
  onChange,
}: {
  tab: "items" | "overview";
  onChange: (t: "items" | "overview") => void;
}) {
  return (
    <div className="flex gap-1 border-b border-[var(--border)] px-3 py-2" role="tablist">
      {(["items", "overview"] as const).map((t) => (
        <button
          key={t}
          type="button"
          role="tab"
          aria-selected={tab === t}
          onClick={() => onChange(t)}
          className={cn(
            "rounded-full px-3 py-1 text-xs font-medium",
            tab === t
              ? "bg-[color-mix(in_srgb,var(--text)_9%,transparent)] text-[var(--accent-text)]"
              : "text-[var(--text-muted)]"
          )}
        >
          {t === "items" ? "Items" : "Overview"}
        </button>
      ))}
    </div>
  );
}

function canModerateIn(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

/** Sheets and canvases get the same comment thread notes have, in a
 *  drawer beside the item (R-202 — they had none). */
function WithComments({
  workspaceId,
  itemId,
  canEdit,
  children,
}: {
  workspaceId: string;
  itemId: string;
  canEdit: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { data: ws } = useWorkspace(workspaceId);
  return (
    <div className="relative flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      {open && (
        <aside
          aria-label="Comments"
          className="flex w-80 shrink-0 flex-col overflow-y-auto border-l border-[var(--border)] bg-[var(--surface)]"
        >
          <div className="flex items-center justify-end px-2 pt-1">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded p-1 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
            >
              Close
            </button>
          </div>
          <ItemCommentsPanel
            workspaceId={workspaceId}
            itemId={itemId}
            canEdit={canEdit}
            canModerate={canModerateIn(ws?.access_role)}
            defaultOpen
            emptyHint="No comments yet — start the conversation about this item."
          />
          <LinkedSection
            thing={{ kind: "witem", id: itemId }}
            readOnly={!canEdit}
            className="border-t border-[var(--border)] px-3 py-3"
          />
        </aside>
      )}
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          title="Comments"
          aria-label="Open comments"
          className="absolute bottom-3 right-3 z-20 inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs font-medium text-[var(--text)] shadow-sm transition hover:bg-[var(--hover)]"
        >
          <MessageSquare className="h-3.5 w-3.5" />
          Comments
        </button>
      )}
    </div>
  );
}
