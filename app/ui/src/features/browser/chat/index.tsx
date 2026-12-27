import { EyeOff, History, MessageSquarePlus, Plug, Unplug, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { navigate } from "@/app/router";
import { Button, ConfirmDialog, DropdownMenu, EmptyState, IconButton, Popover, Spinner, type MenuEntry } from "@/components/ui";
import { NeedsYouBar } from "@/features/approvals";
import { Composer } from "@/features/composer";
import { openAppSettings, promptly, useProjectsOn } from "@/features/promptly/store";
import { ProjectTile } from "@/features/sidebar/ProjectTile";
import { Timeline } from "@/features/timeline";
import { BROWSER_PROJECT } from "@/lib/browserChat";
import { call } from "@/lib/engine";
import { cn } from "@/lib/cn";
import type { PpWebState } from "@/lib/shell";
import { longAgo } from "@/lib/format";
import type { Thread } from "@/protocol";
import { useProject, useProjects, useChatProviders, useProvidersStore, useSettingsStore, useThreads, useThreadSummary } from "@/stores";
import { Fav } from "../Fav";
import { setLook, useWebStore, web } from "../store";
import { handle } from "../TopBar";
import { Cards } from "./Cards";
import { canBrowse, chatHere, defaultChoice, goOn, groupHere, keptChoice, makeDefault, newChat, pagesHere, readySpare, tie, useChatStore, withPage } from "./chats";

const NARROW = 300;
const WIDE = 720;

/** The chat beside the pages: of the tab in front, of its group, or of the project that is tied to it. */
export function ChatPanel({ state }: { state: PpWebState }) {
  const width = useWebStore((s) => s.look.chatWidth);
  const [dragged, setDragged] = useState<number | null>(null);
  const spare = useChatStore((s) => s.spare);
  const starting = useChatStore((s) => s.starting);
  const placed = chatHere(state);
  const group = groupHere(state);
  const project = useProject(group?.project);
  useProjects();
  const thread = useThreadSummary(placed);
  const providers = useChatProviders();
  const looked = useProvidersStore((s) => s.status === "ready");
  // The person's own default is only known once the settings are here.
  const settled = useSettingsStore((s) => s.settings !== null);
  const id = placed ?? spare;
  const choice = defaultChoice(providers, keptChoice());

  // A chat that is gone (its project was removed, it was deleted elsewhere) leaves its place.
  const [gone, setGone] = useState<string | null>(null);
  useEffect(() => {
    if (!placed || thread) return;
    let off = false;
    call("threads.get", { thread_id: placed }).catch((e: { code?: string }) => !off && e.code === "not_found" && setGone(placed));
    return () => void (off = true);
  }, [placed, thread]);
  useEffect(() => {
    if (gone && gone === placed) void web(group?.project ? "tie" : "chat", group?.project ? { group: group.id } : { chat: "" });
  }, [gone, placed, group?.project, group?.id]);

  const ready = looked && settled && !!choice;
  useEffect(() => {
    if (!placed && !spare && ready) void readySpare();
  }, [placed, spare, ready]);
  // Read while it is shown.
  useEffect(() => {
    if (thread?.unread) void call("threads.update", { thread_id: thread.id, unread: false }).catch(() => {});
  }, [thread?.unread, thread?.id]);

  const edge = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.parentElement!.getBoundingClientRect();
    // It is dragged by the edge at the pages: which side that is depends on where the tabs are.
    const left = e.currentTarget.getBoundingClientRect().left - box.left < box.width / 2;
    const at = e.currentTarget;
    at.setPointerCapture(e.pointerId);
    const to = (x: number) => Math.round(Math.min(Math.max(left ? box.right - x : x - box.left, NARROW), Math.min(WIDE, window.innerWidth * 0.6)));
    const move = (m: PointerEvent) => setDragged(to(m.clientX));
    const up = (m: PointerEvent) => {
      at.removeEventListener("pointermove", move);
      setLook({ chatWidth: to(m.clientX) });
      setDragged(null);
    };
    at.addEventListener("pointermove", move);
    at.addEventListener("pointerup", up, { once: true });
  };
  const step = (by: number) => setLook({ chatWidth: Math.min(Math.max(width + by, NARROW), WIDE) });

  return (
    <aside aria-label="Chat" className="chat" style={{ width: dragged ?? width }}>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Width of the chat"
        aria-valuenow={dragged ?? width}
        aria-valuemin={NARROW}
        aria-valuemax={WIDE}
        tabIndex={0}
        className="edge"
        data-over={dragged === null ? undefined : ""}
        onPointerDown={edge}
        onKeyDown={(e) => (e.key === "ArrowLeft" ? step(20) : e.key === "ArrowRight" ? step(-20) : undefined)}
      />
      <Head state={state} thread={thread} />
      {id ? (
        <>
          <div className="min-h-0 flex-1">
            <Timeline key={id} threadId={id} side empty={<Welcome project={project?.name} />} />
          </div>
          <div className="shrink-0">
            <Cards threadId={id} state={state} />
            <div className="flex flex-col gap-2 px-4 empty:hidden">
              <NeedsYouBar threadId={id} />
            </div>
            <Writing threadId={id} state={state} tied={!!group?.project} />
          </div>
        </>
      ) : ready || starting || !looked ? (
        <div className="grid flex-1 place-items-center">
          <Spinner label="Starting" />
        </div>
      ) : (
        <EmptyState
          icon={<Plug />}
          title="Connect Claude Code to chat here"
          description="The chat runs on your own Claude subscription, through Claude Code: on this computer, or on another one of yours that is on and connected to your Promptly account."
          action={
            <Button
              variant="primary"
              onClick={() => openAppSettings("providers")}
            >
              Open agent settings
            </Button>
          }
        />
      )}
    </aside>
  );
}

function Welcome({ project }: { project?: string }) {
  if (project) return <EmptyState compact title={`${project}'s chat`} description="The same conversation as in Projects. It can use the tabs in this group and open more." />;
  return <EmptyState compact title="Ask about this page, or have something done" description="It reads the page you're on, opens others, clicks and fills in forms. It asks before it sends anything, and never signs in or pays." />;
}

function Writing({ threadId, state, tied }: { threadId: string; state: PpWebState; tied: boolean }) {
  const off = useChatStore((s) => s.off);
  const providers = useChatProviders();
  useSettingsStore((s) => s.settings?.ui);
  const pages = pagesHere(state, off);
  const thread = useThreadSummary(threadId);
  const now = thread ? { provider: thread.provider_id, model: thread.model ?? null } : null;
  const standard = defaultChoice(providers, keptChoice());
  const before = useCallback(() => withPage(threadId), [threadId]);
  return (
    <Composer
      threadId={threadId}
      side
      beside={{
        placeholder: pages.some((t) => !t.private) ? (pages.length > 1 ? "Ask about these pages…" : "Ask about this page…") : "Ask anything…",
        before,
        row: pages.length ? (
          <>
            {pages.map((t) => (
              <span key={t.id} role="listitem" className="page" title={t.private ? `${t.title}\nThe chat can't see this page` : `${t.title}\nSent along with your message`}>
                <Fav url={t.url} app={t.app} size={14} />
                <span className="n">{t.title || t.url}</span>
                {t.private ? (
                  <EyeOff className="mr-1 size-3 shrink-0" aria-label="The chat can't see this page" />
                ) : (
                  <button type="button" aria-label={`Leave ${t.title || "this page"} out`} title="Leave this page out" onClick={() => useChatStore.setState((s) => ({ off: { ...s.off, [t.url]: true } }))}>
                    <X className="size-3" />
                  </button>
                )}
              </span>
            ))}
          </>
        ) : undefined,
        // A project's chat is the project's: its model is chosen like there.
        models: tied
          ? undefined
          : {
              fits: canBrowse,
              onOther: (provider, model) => void newChat({ provider, model }),
              standard: now && (standard?.provider !== now.provider || standard.model !== now.model) ? () => makeDefault(now) : undefined,
            },
      }}
    />
  );
}

function Head({ state, thread }: { state: PpWebState; thread: Thread | undefined }) {
  const group = groupHere(state);
  const project = useProject(group?.project);
  const { projects } = useProjects();
  const on = useProjectsOn();
  const ties: MenuEntry[] = projects.filter((p) => p.exists && p.id !== project?.id).map((p) => ({ label: p.name, icon: <ProjectTile project={p} size="sm" />, onSelect: () => void tie(p) }));
  const items: MenuEntry[] = project
    ? [
        {
          label: `Go to ${project.name} in Projects`,
          onSelect: () => {
            if (thread) navigate({ name: "thread", threadId: thread.id });
            void promptly()?.show(false);
          },
        },
        { label: "Untie from the project", icon: <Unplug />, onSelect: () => void web("tie", { group: group!.id }) },
      ]
    : ties.length
      ? ties
      : [{ label: "You have no projects yet", disabled: true }];
  const name = thread && thread.title !== "New thread" ? thread.title : "New chat";
  return (
    <header className="chathead" data-handle {...handle}>
      {project ? <ProjectTile project={project} size="sm" /> : null}
      <h2 title={project ? project.name : name}>{project ? project.name : name}</h2>
      {project ? null : (
        <>
          <IconButton size="sm" label="New chat" icon={<MessageSquarePlus />} disabled={!thread} onClick={() => void newChat()} />
          <Earlier state={state} />
        </>
      )}
      {on ? (
        <DropdownMenu
          align="end"
          trigger={
            <button type="button" className="ib" title={project ? "Its project" : "Tie to a project"} aria-label={project ? "Its project" : "Tie these tabs to a project"}>
              <Plug className={cn("i", project && "text-accent-text")} />
            </button>
          }
          items={items}
        />
      ) : null}
      <IconButton size="sm" label="Close the chat" icon={<X />} onClick={() => setLook({ chat: false })} />
    </header>
  );
}

/** The chats of before, newest first. One that has tabs open goes there. */
function Earlier({ state }: { state: PpWebState }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      className="w-80 max-w-[calc(100vw-16px)] p-1.5"
      trigger={
        <button type="button" className="ib" title="Earlier chats" aria-label="Earlier chats">
          <History className="i" />
        </button>
      }
    >
      <List state={state} done={() => setOpen(false)} />
    </Popover>
  );
}

function List({ state, done }: { state: PpWebState; done: () => void }) {
  const { threads, status } = useThreads(BROWSER_PROJECT);
  const [remove, setRemove] = useState<Thread | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // With profiles, only this one's.
  const [own, setOwn] = useState<{ only: string[] | null; not: string[] } | null>(null);
  const now = state.profile?.now;
  useEffect(() => {
    if (now === undefined) return setOwn(null);
    void web("profile-chats").then((o) => setOwn((o ?? { only: [], not: [] }) as { only: string[] | null; not: string[] }));
  }, [now]);
  const all = useMemo(
    () => (now !== undefined && !own ? [] : threads.filter((t) => (t.preview || t.title !== "New thread") && (!own || (own.only ? own.only.includes(t.id) : !own.not.includes(t.id))))),
    [threads, own, now],
  );
  if (!all.length) return <p className="px-2 py-3 text-fg-muted">{status === "loading" ? "Looking…" : "Your chats show up here once you've sent something."}</p>;
  return (
    <div ref={box}>
      <ul className="max-h-96 overflow-y-auto">
        {all.map((t) => {
          const at = state.tabs.some((x) => x.place === t.id);
          return (
            <li key={t.id} className="group flex items-center rounded-md hover:bg-hover">
              <button
                type="button"
                className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left focus-ring"
                onClick={() => {
                  done();
                  void goOn(t);
                }}
              >
                <span className="block truncate font-medium">{t.title}</span>
                <span className="block truncate text-xs text-fg-subtle">{at ? "Its tabs are open" : longAgo(t.updated_at)}</span>
              </button>
              <IconButton size="sm" className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100" label={`Delete "${t.title}"`} icon={<X />} onClick={() => setRemove(t)} />
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={!!remove}
        onOpenChange={(o) => !o && setRemove(null)}
        title={`Delete "${remove?.title ?? ""}"?`}
        description="The conversation is gone for good. Its tabs stay open."
        confirmLabel="Delete"
        destructive
        onConfirm={async () => {
          const id = remove!.id;
          const at = state.tabs.find((x) => x.place === id);
          await call("threads.delete", { thread_id: id, remove_worktree: false, force: false });
          if (at) await web("chat", { id: at.id, chat: "" });
        }}
      />
    </div>
  );
}
