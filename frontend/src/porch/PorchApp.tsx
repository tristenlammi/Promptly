import { useQuery } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { Bell, Bookmark, Check, CircleDashed, Image as ImageIcon, Loader2, Newspaper, PenSquare, Plus, Search, Settings, Users, ImagePlus, Archive } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";

import { porchApi, type Bootstrap } from "@/api/porch";
import { NetworkStatusToast } from "@/components/layout/NetworkStatusToast";
import { BoardButton } from "@/components/frame/BoardButton";
import { useInFrame } from "@/components/frame/dockState";
import { InstallFromLink } from "@/components/pwa/InstallFromLink";
import { Count } from "@/components/shared/Count";
import { IconButton } from "@/components/shared/IconButton";
import { PageHeader } from "@/components/shared/PageHeader";
import { useIsMobile } from "@/hooks/useIsMobile";
import { ItemButton, List } from "@/items/ui";
import "@/items/ui/items.css";
import { cn } from "@/utils/cn";

import "./porch.css";
import { useGroupActions } from "./actions";
import { BOOTSTRAP_KEY, discoverKey } from "./cache";
import { NewGroupSheet } from "./components/GroupSheets";
import { SearchSheet } from "./components/SearchSheet";
import { StoryComposer } from "./components/stories/StoryComposer";
import { StoryViewer } from "./components/stories/StoryViewer";
import { PostingChip } from "./components/PostingChip";
import { ActionSheet, GroupTile, PorchAvatar } from "./components/ui";
import { PorchContext, usePorch } from "./context";
import { usePorchEvents } from "./live";
import { ActivityPage } from "./pages/ActivityPage";
import { ArchivePage } from "./pages/ArchivePage";
import { FeedPage } from "./pages/FeedPage";
import { GroupPage } from "./pages/GroupPage";
import { DiscoverRow, GroupsPage, InviteRow } from "./pages/GroupsPage";
import { EditPostPage, NewPostPage } from "./pages/NewPostPage";
import { PostPage } from "./pages/PostPage";
import { ProfilePage } from "./pages/ProfilePage";
import { SavedPage } from "./pages/SavedPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SCROLLER_ID } from "./scroll";
import { usePorchStore } from "./store";

type Route =
  | { page: "feed" }
  | { page: "groups" }
  | { page: "activity" }
  | { page: "saved" }
  | { page: "settings" }
  | { page: "new" }
  | { page: "edit"; id: string }
  | { page: "post"; id: string }
  | { page: "group"; id: string }
  | { page: "user"; id: string }
  | { page: "stories"; id: string }
  | { page: "newStory" }
  | { page: "archive" }
  | { page: "unknown" };

const ID = "([0-9a-fA-F-]{36})";

function parse(path: string): Route {
  const p = path.replace(/\/+$/, "") || "/porch";
  if (p === "/porch") return { page: "feed" };
  if (p === "/porch/groups") return { page: "groups" };
  if (p === "/porch/activity") return { page: "activity" };
  if (p === "/porch/saved") return { page: "saved" };
  if (p === "/porch/settings") return { page: "settings" };
  if (p === "/porch/new") return { page: "new" };
  if (p === "/porch/story/new") return { page: "newStory" };
  if (p === "/porch/archive") return { page: "archive" };
  let m = new RegExp(`^/porch/p/${ID}$`).exec(p);
  if (m) return { page: "post", id: m[1] };
  m = new RegExp(`^/porch/p/${ID}/edit$`).exec(p);
  if (m) return { page: "edit", id: m[1] };
  m = new RegExp(`^/porch/g/${ID}$`).exec(p);
  if (m) return { page: "group", id: m[1] };
  m = new RegExp(`^/porch/u/${ID}$`).exec(p);
  if (m) return { page: "user", id: m[1] };
  m = new RegExp(`^/porch/stories/${ID}$`).exec(p);
  if (m) return { page: "stories", id: m[1] };
  return { page: "unknown" };
}

/**
 * ``/porch/*`` — Porch, Promptly's own social app: photos and news shared
 * through groups. Its own app on a phone and when installed (manifest scope
 * ``/porch/``); inside Promptly's layout in a desktop browser (``PorchGate``).
 */
/**
 * Porch. Inside Promptly it's a page in the frame (``embedded``). Only the
 * installed Porch app shows Porch on its own.
 */
export function PorchApp({ embedded = false }: { embedded?: boolean } = {}) {
  const location = useLocation();
  const isPhone = useIsMobile(767);
  const inFrame = useInFrame();
  const q = useQuery({
    queryKey: BOOTSTRAP_KEY,
    queryFn: porchApi.bootstrap,
    staleTime: 30_000,
    retry: (n, err) => !(isAxiosError(err) && err.response?.status === 404) && n < 2,
  });
  const b = q.data;
  const off = isAxiosError(q.error) && q.error.response?.status === 404;
  usePorchEvents(!!b);

  // Porch's accent on the whole page (sheets render in a portal).
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.porch = "";
    root.dataset.itemApp = "";
    return () => {
      delete root.dataset.porch;
      delete root.dataset.itemApp;
    };
  }, []);

  // The Activity badge: new comments, reactions and mentions since you last
  // looked, plus invites and tag requests waiting for an answer.
  const [top, setTop] = useState<HTMLElement | null>(null);
  const unseen = b?.activity_unseen ?? 0;
  useEffect(() => {
    const before = document.title;
    return () => {
      document.title = before;
    };
  }, []);
  useEffect(() => {
    document.title = unseen ? `(${unseen}) Porch` : "Porch";
  }, [unseen]);

  // Each page opens at its top; the feed comes back where you left it.
  const route = parse(location.pathname);
  // Stories open over the feed, which keeps its place underneath.
  const overFeed = route.page === "stories" || route.page === "newStory";
  const key = route.page === "feed" || overFeed ? "feed" : location.pathname;
  const scrolls = useRef(new Map<string, number>());
  const lastKey = useRef(key);
  useLayoutEffect(() => {
    const el = document.getElementById(SCROLLER_ID);
    if (!el || lastKey.current === key) return;
    scrolls.current.set(lastKey.current, el.scrollTop);
    lastKey.current = key;
    el.scrollTop = key === "feed" ? (scrolls.current.get("feed") ?? 0) : 0;
  }, [key]);

  if (location.pathname === "/porch") {
    return <Navigate replace to={{ pathname: "/porch/", search: location.search, hash: location.hash }} />;
  }
  if (route.page === "unknown") return <Navigate replace to="/porch/" />;

  const frame = (children: ReactNode) => (
    <div
      className={cn(
        "relative flex flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]",
        embedded ? "h-full min-h-0" : "h-[100dvh] pl-safe pr-safe pt-safe",
      )}
    >
      {children}
      {!embedded && (
        <>
          <InstallFromLink appName="Porch" iconSrc="/item-icons/porch-192.png" description="Share photos and news with your family and friends on this Promptly, as its own app." />
          <NetworkStatusToast />
        </>
      )}
    </div>
  );

  if (!b) {
    return frame(
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-[var(--text-muted)]">
        {q.isPending ? (
          <Loader2 className="h-6 w-6 animate-spin" aria-label="Loading Porch" />
        ) : off ? (
          <>
            <Newspaper className="h-7 w-7" aria-hidden />
            <p className="max-w-sm text-base text-[var(--text)]">Porch isn't turned on for you. Ask the person who runs this Promptly.</p>
            <BoardButton className="absolute left-3 top-3" />
          </>
        ) : (
          <>
            <p className="text-[var(--text)]">Couldn't reach Porch.</p>
            <ItemButton variant="secondary" onClick={() => void q.refetch()}>
              Try again
            </ItemButton>
          </>
        )}
      </div>,
    );
  }

  let page: ReactNode;
  switch (route.page) {
    case "feed":
    case "stories":
    case "newStory":
      page = <FeedPage />;
      break;
    case "groups":
      page = <GroupsPage />;
      break;
    case "activity":
      page = <ActivityPage />;
      break;
    case "saved":
      page = <SavedPage />;
      break;
    case "settings":
      page = <SettingsPage />;
      break;
    case "archive":
      page = <ArchivePage />;
      break;
    case "new":
      page = <NewPostPage key={location.search} />;
      break;
    case "edit":
      page = <EditPostPage key={route.id} postId={route.id} />;
      break;
    case "post":
      page = <PostPage key={route.id} postId={route.id} />;
      break;
    case "group":
      page = <GroupPage key={route.id} groupId={route.id} />;
      break;
    case "user":
      page = <ProfilePage key={route.id} userId={route.id} />;
      break;
  }

  const mine = route.page === "user" && route.id === b.me.id;
  const main = route.page === "feed" || overFeed ? "feed" : route.page === "groups" ? "groups" : route.page === "activity" ? "activity" : mine ? "you" : null;
  // The composer is full screen on a phone.
  const bar = route.page !== "new" && route.page !== "edit";
  // Inside Promptly's frame there's a <main> already.
  const Main = embedded ? "div" : "main";
  return (
    <PorchContext.Provider value={{ isPhone, embedded, top, b }}>
      {frame(
        isPhone ? (
          <>
            {main && <Top part={main} b={b} here={inFrame} />}
            <div ref={setTop} className="shrink-0" />
            <Main id={SCROLLER_ID} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              {page}
            </Main>
            <PostingChip floating={false} />
            {bar && !inFrame && <PhoneBar b={b} route={route} />}
          </>
        ) : (
          <>
          {main && <Top part={main} b={b} here />}
          <div ref={setTop} className="shrink-0" />
          <div className="flex min-h-0 flex-1">
            <SideNav b={b} route={route} />
            <div data-toast-anchor className="relative flex min-w-0 flex-1 flex-col">
              <Main id={SCROLLER_ID} className="min-h-0 min-w-0 flex-1 overflow-y-auto">
                <div className="px-2 lg:px-6">{page}</div>
              </Main>
              <PostingChip floating />
            </div>
            <RightPanel b={b} />
          </div>
          </>
        ),
      )}
      {route.page === "stories" && <StoryViewer key={route.id} userId={route.id} />}
      {route.page === "newStory" && <StoryComposer />}
      <GlobalSheets />
    </PorchContext.Provider>
  );
}

function GlobalSheets() {
  const open = usePorchStore((s) => s.newGroupOpen);
  const set = usePorchStore((s) => s.setNewGroupOpen);
  const searching = usePorchStore((s) => s.searchOpen);
  const setSearching = usePorchStore((s) => s.setSearchOpen);
  return (
    <>
      <NewGroupSheet open={open} onClose={() => set(false)} />
      <SearchSheet open={searching} onClose={() => setSearching(false)} />
    </>
  );
}

type Main = "feed" | "groups" | "activity" | "you";

/** The top of Porch's four main pages. ``here``: with its parts and its button
 *  (in the installed app on a phone those are at the bottom). */
function Top({ part, b, here }: { part: Main; b: Bootstrap; here: boolean }) {
  const navigate = useNavigate();
  const { isPhone } = usePorch();
  const [making, setMaking] = useState(false);
  const { setSearchOpen, setNewGroupOpen, photosOnly, setPhotosOnly } = usePorchStore();
  const to: Record<Main, string> = { feed: "/porch/", groups: "/porch/groups", activity: "/porch/activity", you: `/porch/u/${b.me.id}` };
  return (
    <>
      <PageHeader<Main>
        title="Porch"
        sections={
          here
            ? [
                { value: "feed", label: "Feed" },
                { value: "groups", label: "Groups" },
                { value: "activity", label: "Activity", count: b.activity_unseen },
                { value: "you", label: "You" },
              ]
            : undefined
        }
        section={part}
        onSection={(v) => navigate(to[v])}
        end={<IconButton label="Search posts" icon={Search} onClick={() => setSearchOpen(true)} />}
        more={[
          part === "feed" && { label: "Photos only", icon: ImageIcon, checked: photosOnly, onSelect: () => setPhotosOnly(!photosOnly) },
          part === "feed" && { type: "divider" as const },
          { label: "New photo post", icon: ImagePlus, onSelect: () => navigate("/porch/new?photos=1") },
          { label: "New story", icon: CircleDashed, onSelect: () => navigate("/porch/story/new") },
          { label: "New group", icon: Users, onSelect: () => setNewGroupOpen(true) },
          { type: "divider" },
          { label: "Saved", icon: Bookmark, onSelect: () => navigate("/porch/saved") },
          { label: "Story archive", icon: Archive, onSelect: () => navigate("/porch/archive") },
          { label: "Settings", icon: Settings, onSelect: () => navigate("/porch/settings") },
        ]}
        action={!here ? undefined : isPhone ? { label: "New post or story", onClick: () => setMaking(true) } : { label: "New post", onClick: () => navigate("/porch/new") }}
      />
      <NewSheet open={making} onClose={() => setMaking(false)} />
    </>
  );
}

function NewSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  return (
    <ActionSheet
      open={open}
      onClose={onClose}
      title="New"
      actions={[
        { label: "Post", icon: PenSquare, hint: "Words, a poll or news, with photos if you like", onClick: () => navigate("/porch/new") },
        { label: "Photo post", icon: ImageIcon, hint: "Straight to picking photos and videos", onClick: () => navigate("/porch/new?photos=1") },
        { label: "Story", icon: CircleDashed, hint: "A photo, video or a few words, for a day", onClick: () => navigate("/porch/story/new") },
      ]}
    />
  );
}

/** The installed Porch app on a phone: Feed, Groups, new, Activity, You at the
 *  bottom. Inside Promptly, whose own dock is there, they are in the top. */
function PhoneBar({ b, route }: { b: Bootstrap; route: Route }) {
  const [making, setMaking] = useState(false);
  const tab = "relative flex min-h-[52px] flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]";
  const is = (on: boolean) => (on ? "text-[var(--text)]" : "text-[var(--text-muted)]");
  const me = (route.page === "user" && route.id === b.me.id) || route.page === "saved" || route.page === "settings" || route.page === "archive";
  // The one you're on lies on grey, as in the dock.
  const pill = (on: boolean) => cn("relative flex h-7 w-12 items-center justify-center rounded-full transition-colors", on && "bg-[var(--active)]");
  const inGroups = route.page === "groups" || route.page === "group";
  return (
    <nav aria-label="Porch" className="flex shrink-0 items-stretch border-t border-[var(--line)] bg-[var(--bg)] pb-safe">
      <Link to="/porch/" aria-current={route.page === "feed" ? "page" : undefined} className={cn(tab, is(route.page === "feed"))}>
        <span className={pill(route.page === "feed")}><Newspaper className="h-5 w-5" aria-hidden /></span>
        Feed
      </Link>
      <Link to="/porch/groups" aria-current={route.page === "groups" ? "page" : undefined} className={cn(tab, is(inGroups))}>
        <span className={pill(inGroups)}><Users className="h-5 w-5" aria-hidden /></span>
        Groups
      </Link>
      <button type="button" onClick={() => setMaking(true)} aria-label="New post or story" aria-haspopup="dialog" className={tab}>
        <span className="flex h-10 w-12 items-center justify-center rounded-[var(--r-btn)] bg-[var(--accent)] text-[var(--on-accent)]">
          <Plus className="h-5 w-5" aria-hidden />
        </span>
      </button>
      <Link to="/porch/activity" aria-current={route.page === "activity" ? "page" : undefined} className={cn(tab, is(route.page === "activity"))}>
        <span className={pill(route.page === "activity")}>
          <Bell className="h-5 w-5" aria-hidden />
          <Count n={b.activity_unseen} className="absolute -top-1 right-0.5" />
        </span>
        Activity
      </Link>
      <Link to={`/porch/u/${b.me.id}`} aria-current={me ? "page" : undefined} className={cn(tab, is(me))}>
        <span className={pill(me)}><PorchAvatar user={b.me} size={22} /></span>
        You
      </Link>
      <NewSheet open={making} onClose={() => setMaking(false)} />
    </nav>
  );
}

/** Computer: your groups with their ticks, and Find groups. */
function SideNav({ b, route }: { b: Bootstrap; route: Route }) {
  const { setTicks } = useGroupActions();
  return (
    <nav aria-label="Your groups" className="flex w-60 shrink-0 flex-col gap-1 overflow-y-auto p-3 pt-1">
      <div className="flex items-center justify-between px-3 pb-1">
        <h2 id="porch-feed-groups" className="text-xs font-semibold text-[var(--text-muted)]">
          <span className="hidden lg:inline">In your feed</span>
          <span className="lg:hidden">Your groups</span>
        </h2>
      </div>
      {/* On wide screens these ticks are the feed's group picker (the chips
          above the feed are for phones and tablets). */}
      <div role="group" aria-labelledby="porch-feed-groups">
      <ul className="flex flex-col">
        {b.groups.map((g) => {
          const here = route.page === "group" && route.id === g.id;
          return (
            <li key={g.id} className={cn("flex items-center rounded-xl", here && "bg-[var(--active)]")}>
              <button
                type="button"
                role="checkbox"
                aria-checked={!!g.in_feed}
                aria-label={`${g.name} in your feed`}
                onClick={() => setTicks({ [g.id]: !g.in_feed })}
                className="hidden h-10 w-9 shrink-0 items-center justify-center rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] lg:flex"
              >
                <span
                  aria-hidden
                  className={cn(
                    "flex h-[18px] w-[18px] items-center justify-center rounded border",
                    g.in_feed ? "border-transparent bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] bg-[var(--surface)]",
                  )}
                >
                  {g.in_feed && <Check className="h-3.5 w-3.5" />}
                </span>
              </button>
              <Link
                to={`/porch/g/${g.id}`}
                aria-current={here ? "page" : undefined}
                className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl pl-3 pr-2 text-sm text-[var(--text)] hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] lg:pl-0"
              >
                <GroupTile group={g} size={24} />
                <span className="truncate">{g.name}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      </div>
      <Link to="/porch/groups#find" className="flex h-10 items-center gap-2 rounded-[var(--r-row)] px-3 text-sm text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)]">
        <Search className="h-[18px] w-[18px]" aria-hidden /> Find groups
      </Link>
    </nav>
  );
}

/** Desktop: invites waiting, groups to join, and New group. */
function RightPanel({ b }: { b: Bootstrap }) {
  const setNewGroup = usePorchStore((s) => s.setNewGroupOpen);
  const discover = useQuery({ queryKey: discoverKey(""), queryFn: () => porchApi.discover(""), staleTime: 60_000 });
  const toJoin = useMemo(() => (discover.data ?? []).slice(0, 3), [discover.data]);
  // Nothing waiting and nothing to join: no column, and the feed sits in the middle.
  if (!b.invites.length && !toJoin.length) return null;
  return (
    <aside aria-label="This week" className="hidden w-72 shrink-0 flex-col gap-5 overflow-y-auto p-4 pt-1 xl:flex">
      {b.invites.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-[var(--text)]">Invites</h2>
          <List>
            {b.invites.map((g) => (
              <InviteRow key={g.id} g={g} compact />
            ))}
          </List>
        </section>
      )}
      {toJoin.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-[var(--text)]">Groups you can join</h2>
          <List>
            {toJoin.map((g) => (
              <DiscoverRow key={g.id} g={g} compact />
            ))}
          </List>
        </section>
      )}
      <section className="flex flex-col gap-2 ui-card p-4">
        <h2 className="text-sm font-semibold text-[var(--text)]">Start a group</h2>
        <p className="text-xs text-[var(--text-muted)]">Family, your mates, a hobby. Only the people in it see its posts.</p>
        <ItemButton variant="secondary" size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setNewGroup(true)} className="w-fit">
          New group
        </ItemButton>
      </section>
    </aside>
  );
}
