import { ChevronDown, Plus } from "lucide-react";
import { navigate } from "@/app/router";
import { DropdownMenu, type MenuEntry } from "@/components/ui";
import { isBare } from "@/lib/away";
import { cn } from "@/lib/cn";
import { updateUiSettings, useProject, useThreads } from "@/stores";
import { mainThreadId } from "./model";
import { openNewThread } from "./NewThreadDialog";
import { StatusMark } from "./Rows";

/** More chats than this are left to the sidebar. */
const LISTED = 12;
/** Where the list of projects is another page's, which has no chats in it. */
const LISTED_BARE = 60;

/**
 * The title of the open chat, in the top bar: a click lists the project's chats (Main first,
 * then the latest), so the sidebar can keep to one row per project.
 */
export function ChatSwitcher({ projectId, threadId, title }: { projectId: string; threadId: string; title: string }) {
  const project = useProject(projectId);
  const { threads } = useThreads(projectId);
  const mainId = project ? mainThreadId(project) : null;
  const main = threads.find((t) => t.id === mainId);
  const others = threads.filter((t) => t !== main).sort((a, b) => b.updated_at - a.updated_at);
  const chats = main ? [main, ...others] : others;

  const listed = isBare() ? LISTED_BARE : LISTED;
  const items: MenuEntry[] = [
    { label: `Chats in ${project?.name ?? "this project"}`, heading: true },
    ...chats.slice(0, listed).map((t) => ({
      label: <span className={cn(t.id === threadId ? "font-semibold" : "text-fg-muted")}>{t === main ? "Main" : t.title}</span>,
      icon: <StatusMark thread={t} />,
      onSelect: () => navigate({ name: "thread", threadId: t.id }),
    })),
    ...(chats.length > listed && !isBare() ? [{ label: `Show all ${chats.length} in the sidebar`, onSelect: () => updateUiSettings({ sidebar: { open: { [projectId]: true } }, layout: { sidebarOpen: true } }) }] : []),
    {},
    { label: "New thread…", icon: <Plus />, onSelect: () => openNewThread(projectId) },
  ];

  return (
    <DropdownMenu
      align="start"
      trigger={
        <button
          type="button"
          title="Go to another chat of this project"
          className="no-drag inline-flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-fg-muted hover:bg-hover hover:text-fg focus-ring data-[state=open]:bg-hover"
        >
          <span className="min-w-0 truncate">{title}</span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0" />
        </button>
      }
      items={items}
    />
  );
}
