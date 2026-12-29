import { useQuery } from "@tanstack/react-query";
import { ClipboardList, File, FileText, Film, Image, LayoutGrid, MessageCircle, MessagesSquare, Music, PenTool, Table2, Users, type LucideIcon } from "lucide-react";

import { recentsApi, type RecentEntry } from "@/api/recents";
import { Mark } from "@/components/shared/Mark";
import { APP_COLOURS } from "@/items/appColours";

import { appIcon } from "./parts";

/** What was opened last: the board's "Go on with" tile and the box in the dock. */

export const RECENTS_KEY = ["today-recents"];

/** The last things you opened across Promptly, newest first. */
export const useRecents = (enabled = true) => useQuery({ queryKey: RECENTS_KEY, queryFn: () => recentsApi.list(12), refetchOnWindowFocus: true, staleTime: 30_000, enabled });

function look(e: RecentEntry): { app: string; icon: LucideIcon } {
  switch (e.kind) {
    case "document":
      return { app: "files", icon: FileText };
    case "sheet":
      return { app: "files", icon: Table2 };
    case "whiteboard":
      return { app: "files", icon: PenTool };
    case "form":
      return { app: "forms", icon: ClipboardList };
    case "item":
      return { app: e.icon, icon: appIcon(e.icon) };
    case "chat":
      return { app: "chat", icon: MessagesSquare };
    case "room":
      return { app: "rooms", icon: e.icon === "dm" ? MessageCircle : Users };
    case "workspace_item":
      return { app: "workspaces", icon: e.icon === "sheet" ? Table2 : e.icon === "canvas" ? PenTool : e.icon === "note" ? FileText : LayoutGrid };
    default:
      return { app: "files", icon: e.icon === "image" ? Image : e.icon === "video" ? Film : e.icon === "audio" ? Music : File };
  }
}

export function RecentMark({ e, size = 26 }: { e: RecentEntry; size?: number }) {
  const { app, icon } = look(e);
  return <Mark icon={icon} colour={APP_COLOURS[app] ?? APP_COLOURS.files} size={size} />;
}

/** "Sheet, 5 min ago". An app's own file that is called after the app says it once. */
export function recentWords(e: RecentEntry): string {
  const said = e.detail && !e.title.toLowerCase().startsWith(e.detail.toLowerCase()) && !e.detail.toLowerCase().startsWith(e.title.toLowerCase());
  const when = ago(e.opened_at);
  return said ? `${e.detail}, ${when}` : when.charAt(0).toUpperCase() + when.slice(1);
}

export function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  if (d < 7) return d === 1 ? "yesterday" : `${d} days ago`;
  return new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" });
}
