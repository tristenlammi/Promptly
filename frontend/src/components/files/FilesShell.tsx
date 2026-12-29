import { useQuery } from "@tanstack/react-query";
import {
  Blocks,
  Bot,
  ChevronDown,
  ChevronRight,
  Clock,
  FolderOpen,
  Home,
  Images,
  Import,
  LayoutGrid,
  Loader2,
  Menu,
  MessagesSquare,
  ShieldCheck,
  ShieldAlert,
  Share2,
  Smartphone,
  Star,
  Trash2,
  X,
  Sparkles,
} from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useMatch, useNavigate, useSearchParams } from "react-router-dom";

import { filesShellApi } from "@/api/filesShell";
import { BoardButton } from "@/components/frame/BoardButton";
import { BoardLead } from "@/components/frame/dockState";
import { useSubfolders } from "@/hooks/useFiles";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useWorkspaces } from "@/hooks/useWorkspaces";
import { useAuthStore } from "@/store/authStore";
import { useFilesShellStore } from "@/store/filesShellStore";
import { cn } from "@/utils/cn";

import { DriveAiDialog, useDriveAi } from "./DriveAiDialog";
import { DriveFolderTree } from "./DriveFolderTree";
import { formatRelativeTime, humanSize } from "./helpers";
import { NewMenu } from "./NewMenu";

/**
 * The Files area's frame (WP-3.5, Part C §2.2 / §2.4):
 *
 * * 1024 px and wider — a rail: + New, Home, My files with its folder
 *   tree, Shared, Workspaces, Starred, Trash, "From chats", the storage
 *   meter and when your data was last backed up. 
 * * 768–1023 px — the same rail as a drawer (the page's Files menu button).
 * * Below 768 px — Home, My files, Shared and More (the drawer) under the
 *   page's name, and a "+" for New.
 *
 * Editor pages (``/files/doc|sheet|whiteboard/:id``) sit outside it.
 */
export function FilesShell() {
  const isPhone = useIsMobile();
  const wide = !useIsMobile(1023);
  const drawerOpen = useFilesShellStore((s) => s.drawerOpen);
  const setDrawerOpen = useFilesShellStore((s) => s.setDrawerOpen);
  const location = useLocation();
  const onPhotos = location.pathname.startsWith("/files/photos");
  useEffect(() => setDrawerOpen(false), [location.pathname, location.search, setDrawerOpen]);

  return (
    <>
      <div className="flex min-h-0 flex-1">
        <aside
          aria-label="Files"
          className="promptly-scroll hidden w-60 shrink-0 overflow-y-auto border-r border-[var(--line)] lg:block"
        >
          <FilesRail />
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* Pages are lazy — keep the rail on screen while one loads. */}
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center text-sm text-[var(--text-muted)]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading…
              </div>
            }
          >
            {/* Where the rail shows, it has the way back to the board. */}
            <BoardLead.Provider value={!wide}>
              <Outlet />
            </BoardLead.Provider>
          </Suspense>
        </div>
      </div>

      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Files menu">
          <button
            type="button"
            aria-label="Close Files menu"
            className="absolute inset-0 bg-black/40"
            onClick={() => setDrawerOpen(false)}
          />
          <div className="promptly-scroll absolute inset-y-0 left-0 w-72 max-w-[85vw] overflow-y-auto bg-[var(--over)] pt-safe shadow-[var(--shadow-lg)] motion-panel-left-in">
            <div className="flex items-center justify-between px-3 pt-2">
              <span className="sr-only">Files</span>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close"
                className="ui-ib"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <FilesRail />
          </div>
        </div>
      )}

      {isPhone && !onPhotos && <FilesPhoneNew />}
    </>
  );
}

/** The "Files menu" button pages show below 1024 px (opens the drawer). */
export function FilesMenuButton({ className }: { className?: string }) {
  const setDrawerOpen = useFilesShellStore((s) => s.setDrawerOpen);
  return (
    <button
      type="button"
      onClick={() => setDrawerOpen(true)}
      aria-label="Files menu"
      data-size="sm"
      className={cn(
        "ui-btn lg:hidden",
        className
      )}
    >
      <Menu className="h-4 w-4" />
      <span className="hidden sm:inline">Files menu</span>
    </button>
  );
}

// ---------------------------------------------------------------------
// Rail
// ---------------------------------------------------------------------
function FilesRail() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const folderMatch = useMatch("/files/folder/:folderId");
  const onMyFiles = useMatch({ path: "/files", end: true }) !== null || (folderMatch !== null && params.get("scope") !== "shared");
  const currentFolderId = onMyFiles ? (folderMatch?.params.folderId ?? null) : null;
  const treeVersion = useFilesShellStore((s) => s.treeVersion);
  const bumpTree = useFilesShellStore((s) => s.bumpTree);
  const { data: root } = useSubfolders("mine", null);
  const system = (kind: string) => root?.folders.find((f) => f.system_kind === kind);
  const chatUploads = system("chat_uploads");
  const generated = system("generated_root");
  const appsFolder = system("apps");
  const [chatsOpen, setChatsOpen] = useState(false);
  const [wsOpen, setWsOpen] = useState(() => /^\/files\/workspaces/.test(window.location.pathname));
  const { data: workspaces } = useWorkspaces();

  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="-mt-1 flex h-10 items-center gap-1">
        <BoardButton className="-ml-1.5" />
        <span className="text-[length:var(--t-title)] font-semibold">Files</span>
      </div>
      <NewMenu variant="rail" folderId={currentFolderId} onChanged={bumpTree} />

      <nav aria-label="Files sections" className="flex flex-col gap-0.5 text-sm">
        <RailHeading first>Browse</RailHeading>
        <RailLink to="/files/home" icon={Home} label="Home" />
        <RailLink to="/files/photos" icon={Images} label="Photos" />
        <RailLink to="/files" icon={FolderOpen} label="My files" end active={onMyFiles} />
        {onMyFiles && (
          <DriveFolderTree
            embedded
            scope="mine"
            currentFolderId={currentFolderId}
            onNavigate={(id) => navigate(id ? `/files/folder/${id}` : "/files")}
            version={treeVersion}
          />
        )}
        <RailLink to="/files/starred" icon={Star} label="Starred" />
        <RailLink to="/files/recent" icon={Clock} label="Recent" />
        <RailLink to="/files/trash" icon={Trash2} label="Trash" hint="Deleted forever after 30 days" />

        <RailHeading>Shared</RailHeading>
        <RailLink to="/files/shared" icon={Share2} label="Shared with me" />
        <button
          type="button"
          onClick={() => setWsOpen((o) => !o)}
          aria-expanded={wsOpen}
          className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[var(--text-muted)] transition hover:bg-[var(--hover)] hover:text-[var(--text)]"
        >
          <LayoutGrid className="h-4 w-4 shrink-0" />
          <span className="flex-1 truncate">Workspaces</span>
          {wsOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>
        {wsOpen && (
          <ul className="flex flex-col gap-0.5 pl-3">
            {(workspaces ?? []).map((w) => (
              <li key={w.id}>
                <RailLink to={`/files/workspaces/${w.id}`} label={w.title || "Untitled workspace"} small />
              </li>
            ))}
            {workspaces && workspaces.length === 0 && (
              <li className="px-2 py-1 text-xs text-[var(--text-muted)]">No workspaces yet</li>
            )}
          </ul>
        )}

        <RailHeading>Tools</RailHeading>
        <RailLink to="/files/import" icon={Import} label="Import and export" />
        <RailLink to="/files/devices" icon={Smartphone} label="Devices" hint="Back up your phone with the Promptly app" />
        {appsFolder && (
          <RailLink to={`/files/folder/${appsFolder.id}`} icon={Blocks} label="Apps" hint="Each app's data, one folder per app" />
        )}


        <RailLink to="/files/rooms-uploads" icon={MessagesSquare} label="Sent in Rooms" hint="Files you've sent in Rooms. AI never reads them" />
        {(chatUploads || generated) && (
          <>
            <button
              type="button"
              onClick={() => setChatsOpen((o) => !o)}
              aria-expanded={chatsOpen}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[var(--text-muted)] transition hover:bg-[var(--hover)] hover:text-[var(--text)]"
            >
              <Bot className="h-4 w-4 shrink-0" />
              <span className="flex-1 truncate">From chats</span>
              {chatsOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
            {chatsOpen && (
              <ul className="flex flex-col gap-0.5 pl-3">
                {chatUploads && (
                  <li>
                    <RailLink to={`/files/folder/${chatUploads.id}`} label={chatUploads.name} small />
                  </li>
                )}
                {generated && (
                  <li>
                    <RailLink to={`/files/folder/${generated.id}`} label={generated.name} small />
                  </li>
                )}
              </ul>
            )}
          </>
        )}
        <AiSearchRow />
      </nav>

      <StorageMeter />
    </div>
  );
}

/** "AI search · On (n files)" — opens the Ask-your-Drive settings (WP-5.1). */
function AiSearchRow() {
  const [open, setOpen] = useState(false);
  const { data } = useDriveAi();
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[var(--text-muted)] transition hover:bg-[var(--hover)] hover:text-[var(--text)]"
      >
        <Sparkles className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
        <span className="flex-1 truncate">AI search</span>
        <span className="text-xs tabular-nums">
          {!data ? "" : !data.enabled ? "Off" : data.pending > 0 ? "Reading…" : `On, ${data.indexed}`}
        </span>
      </button>
      <DriveAiDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** A quiet group name in the rail: Browse / Shared / Tools. */
function RailHeading({ children, first }: { children: string; first?: boolean }) {
  return (
    <div
      className={cn(
        "px-2 pb-1 text-[12.5px] font-medium text-[var(--text-muted)]",
        !first && "mt-3"
      )}
    >
      {children}
    </div>
  );
}

function RailLink({
  to,
  icon: Icon,
  label,
  end,
  active,
  small,
  hint,
}: {
  to: string;
  icon?: typeof Home;
  label: string;
  end?: boolean;
  active?: boolean;
  small?: boolean;
  hint?: string;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      title={hint}
      className={({ isActive }) =>
        cn(
          "flex items-center gap-2 rounded-[var(--r-row,8px)] px-2 text-left transition",
          small ? "py-1 text-[13px]" : "py-1.5",
          (active ?? isActive)
            ? "bg-[var(--active)] font-medium text-[var(--text)]"
            : "text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)]"
        )
      }
    >
      {Icon && <Icon className="h-4 w-4 shrink-0" />}
      <span className="truncate">{label}</span>
    </NavLink>
  );
}

/** Storage used (files · trash, plus versions kept for recovery) and when
 *  the server last backed everything up. */
function StorageMeter() {
  const isAdmin = useAuthStore((s) => s.user?.role === "admin");
  const [open, setOpen] = useState(false);
  const { data } = useQuery({
    queryKey: ["files-storage"],
    queryFn: () => filesShellApi.storage(),
    staleTime: 60_000,
  });
  if (!data) return null;
  const capped = !!data.cap_bytes;
  const pct = capped ? Math.min(1, data.used_bytes / Math.max(1, data.cap_bytes ?? 1)) : 0;
  const backedUp = data.last_offsite_at ?? data.last_backup_at;
  const stale = !backedUp || Date.now() - new Date(backedUp).getTime() > 48 * 3600 * 1000;
  const badge = (
    <span
      className={cn(
        "flex items-center gap-1.5 text-xs",
        stale ? "text-[var(--warning-ink)]" : "text-[var(--text-muted)]"
      )}
    >
      {stale ? <ShieldAlert className="h-3.5 w-3.5" /> : <ShieldCheck className="h-3.5 w-3.5 " />}
      {backedUp ? `Backed up ${formatRelativeTime(backedUp)}` : "Not backed up yet"}
      {data.last_offsite_at ? ", off-site" : ""}
    </span>
  );
  return (
    <div className="mt-1 border-t border-[var(--border)] pt-2">
      {/* One slim line; what is using the space, and the last backup,
          open underneath. */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={open ? "Hide the details" : "See what is using your space"}
        className="block w-full rounded-md px-2 py-1.5 text-left text-xs text-[var(--text-muted)] transition hover:bg-[var(--hover)] hover:text-[var(--text)]"
      >
        <span className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5">
            Storage
            {stale && <ShieldAlert className="h-3.5 w-3.5 text-[var(--warning-ink)]" aria-label="Backup needs a look" />}
          </span>
          <span className="flex items-center gap-1 tabular-nums">
            {humanSize(data.used_bytes)}
            {capped ? ` of ${humanSize(data.cap_bytes ?? 0)}` : ""}
            {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </span>
        </span>
        {capped && (
          <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-[var(--border)]">
            <span
              className={cn(
                "block h-full rounded-full",
                pct >= 0.95 ? "bg-[var(--danger)]" : pct >= 0.8 ? "bg-[var(--warning-fill)]" : "bg-[var(--text-muted)]"
              )}
              style={{ width: `${Math.max(2, Math.round(pct * 100))}%` }}
            />
          </span>
        )}
      </button>
      {open && (
      <div className="space-y-2 px-2 pb-1 pt-1">
      <div className="text-xs text-[var(--text-muted)]">
        <dl className="space-y-0.5 text-xs">
          {(data.photos_bytes ?? 0) > 0 && (
            <div className="flex justify-between">
              <dt>
                <Link to="/files/photos" className="hover:underline">
                  Photos
                </Link>
              </dt>
              <dd className="tabular-nums">{humanSize(data.photos_bytes ?? 0)}</dd>
            </div>
          )}
          <div className="flex justify-between">
            <dt>{(data.photos_bytes ?? 0) > 0 ? "Other files" : "Files"}</dt>
            <dd className="tabular-nums">{humanSize(data.files_bytes - (data.photos_bytes ?? 0))}</dd>
          </div>
          {(data.rooms_bytes ?? 0) > 0 && (
            <div className="flex justify-between" title="Files you've sent in Rooms">
              <dt>
                <Link to="/files/rooms-uploads" className="hover:underline">
                  Sent in Rooms
                </Link>
              </dt>
              <dd className="tabular-nums">{humanSize(data.rooms_bytes ?? 0)}</dd>
            </div>
          )}
          <div className="flex justify-between">
            <dt>
              <Link to="/files/trash" className="hover:underline">
                Trash
              </Link>
            </dt>
            <dd className="tabular-nums">{humanSize(data.trash_bytes)}</dd>
          </div>
          {data.office_pending_bytes > 0 && (
            <div className="flex justify-between" title="Spreadsheets and whiteboards start counting toward your storage soon">
              <dt>Sheets &amp; boards (free for now)</dt>
              <dd className="tabular-nums">{humanSize(data.office_pending_bytes)}</dd>
            </div>
          )}
          <div
            className="flex justify-between"
            title={
              data.versions_counted
                ? "Earlier versions of your documents, sheets and whiteboards"
                : "Earlier versions of your documents, sheets and whiteboards. They start counting on the date shown"
            }
          >
            <dt>
              {data.versions_counted
                ? "Versions"
                : data.versions_counted_from
                  ? `Versions (free until ${new Date(data.versions_counted_from).toLocaleDateString(undefined, { day: "numeric", month: "short" })})`
                  : "Versions (free)"}
            </dt>
            <dd className="tabular-nums">{humanSize(data.versions_bytes)}</dd>
          </div>
        </dl>
      </div>
      {isAdmin ? (
        <Link to="/settings/server/backups" className="block hover:underline">
          {badge}
        </Link>
      ) : (
        badge
      )}
      </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------
// Phone
// ---------------------------------------------------------------------
/** The parts of Files, under the page's name (``DriveSubNav`` puts them there). */
export function FilesPhoneTabs() {
  // The links are a part of Shared, at an address of their own.
  const onLinks = !!useMatch("/files/links");
  const setDrawerOpen = useFilesShellStore((s) => s.setDrawerOpen);
  const one = ({ isActive }: { isActive: boolean }) =>
    cn(
      "inline-flex h-[calc(var(--h-control)-4px)] flex-1 items-center justify-center rounded-[var(--r-row)] px-2 text-[length:var(--t-body)] font-medium",
      isActive ? "bg-[var(--thumb)] text-[var(--text)] shadow-[var(--shadow-thumb)]" : "text-[var(--text-muted)]"
    );
  return (
    <nav aria-label="Files" className="flex h-[var(--h-control)] min-w-0 flex-1 items-center rounded-[var(--r-btn)] bg-[var(--well)] p-[2px]">
      <NavLink to="/files/home" className={one}>
        Home
      </NavLink>
      <NavLink to="/files" end className={one}>
        My files
      </NavLink>
      <NavLink to="/files/shared" className={({ isActive }) => one({ isActive: isActive || onLinks })} aria-current={onLinks ? "page" : undefined}>
        Shared
      </NavLink>
      <button type="button" onClick={() => setDrawerOpen(true)} aria-haspopup="dialog" className={one({ isActive: false })}>
        More
      </button>
    </nav>
  );
}

/** "New", under the thumb. */
function FilesPhoneNew() {
  const folderMatch = useMatch("/files/folder/:folderId");
  const [params] = useSearchParams();
  const folderId = folderMatch && params.get("scope") !== "shared" ? folderMatch.params.folderId ?? null : null;
  const bumpTree = useFilesShellStore((s) => s.bumpTree);
  const { pathname } = useLocation();
  // Pages that are about something else: nothing new begins there.
  if (/^\/files\/(trash|devices|links|import)/.test(pathname)) return null;
  return (
    <div className="fixed bottom-[calc(16px+var(--dock-room,env(safe-area-inset-bottom,0px))+var(--selection-bar-lift,0px))] right-4 z-30">
      <NewMenu variant="fab" folderId={folderId} onChanged={bumpTree} />
    </div>
  );
}
