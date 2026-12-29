import type { ReactNode } from "react";
import { CalendarDays, CheckSquare, FileText, Film, Image, LayoutGrid, ListChecks, MessagesSquare, Music, PenTool, Table2, User, type LucideIcon } from "lucide-react";

import { tagColor } from "@/api/tags";
import { timeLabel } from "@/calendar/dates";
import { Mark } from "@/components/shared/Mark";
import { ago } from "@/components/today/recents";
import { appIcon, hhmm } from "@/components/today/parts";
import { itemKindWord } from "@/components/workspaces/itemKindWord";
import { APP_COLOURS } from "@/items/appColours";
import { itemLook } from "@/items/hooks";
import { sanitizeSnippet } from "@/lib/sanitizeSnippet";

import type { Found } from "./found";
import { says } from "./places";

/** One thing of yours that was found. */
export interface Mine {
  key: string;
  /** The heading it stands under when everything is shown. */
  group: string;
  title: string;
  second?: ReactNode;
  lead: ReactNode;
  /** An address, or a file that opens in its own editor. */
  to?: string;
  file?: Found["files"][number]["file"];
  end?: string;
  done?: boolean;
  /** It is called what was typed: Enter may open it. */
  named: boolean;
}

const mark = (app: string, icon: LucideIcon = appIcon(app)) => <Mark icon={icon} colour={APP_COLOURS[app]} size={28} />;
const day = (d: Date) => d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
const join = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(", ");

/** The server marks what matched with ``[[HL]]``; other people's words are
 *  never put on the page as HTML without going through here. */
export const chatWords = (raw: string) => sanitizeSnippet(raw.replace(/<\/?mark>/g, "").replace(/\[\[HL\]\]/g, "<mark>").replace(/\[\[\/HL\]\]/g, "</mark>"));
const Html = ({ html }: { html: string }) => <span className="bx-hit" dangerouslySetInnerHTML={{ __html: html }} />;

function fileIcon(f: Found["files"][number]["file"]): LucideIcon {
  if (f.source_kind === "sheet") return Table2;
  if (f.source_kind === "whiteboard") return PenTool;
  const type = f.mime_type ?? "";
  return type.startsWith("image/") ? Image : type.startsWith("video/") ? Film : type.startsWith("audio/") ? Music : FileText;
}

/** All of it as rows, kind by kind: what you most likely mean first. */
export function mineOf(found: Found, query: string): Mine[] {
  const { chats, files, spaces, day: d, pages } = found;
  const out: Mine[] = [];
  const add = (m: Omit<Mine, "named">) => out.push({ ...m, named: says(m.title, query) });

  // Someone who has a page isn't listed again as a contact; the page's row
  // takes their address and number.
  const contactOf = (id: string) => d?.contacts.find((c) => id.endsWith(`:${c.id}`));
  const paged = new Set(pages.map((p) => (p.kind === "contact" ? contactOf(p.id)?.id : undefined)));
  for (const p of pages)
    add({
      key: `page-${p.kind}-${p.id}`,
      group: "Everything about",
      title: p.title,
      second: ((p.kind === "contact" && contactOf(p.id)?.detail) || p.detail || "").replace(/ · /g, ", "),
      lead: (
        <span className="bx-face" aria-hidden>
          {p.thumb ? <img src={p.thumb} alt="" /> : p.emoji || <User />}
        </span>
      ),
      to: p.url,
    });
  for (const e of d?.events ?? []) {
    const at = new Date(e.all_day ? `${e.start}T12:00:00` : e.start);
    add({ key: `event-${e.id}`, group: "Calendar", title: e.title, second: join(day(at), !e.all_day && timeLabel(at), e.location), lead: mark("calendar", CalendarDays), to: e.url });
  }
  for (const t of d?.tasks ?? [])
    add({
      key: `task-${t.id}`,
      group: "Tasks",
      title: t.title,
      second: join(t.done ? "Done" : t.due && `Due ${day(new Date(`${t.due}T12:00:00`))}`, t.time && hhmm(t.time), t.list !== "Inbox" && t.list) || "Task",
      lead: mark("tasks", CheckSquare),
      to: t.url,
      done: t.done,
    });
  for (const c of d?.contacts ?? []) if (!paged.has(c.id)) add({ key: `contact-${c.id}`, group: "Contacts", title: c.name, second: c.detail.replace(/ · /g, ", ") || "Contact", lead: mark("contacts"), to: c.url });
  for (const n of d?.notes ?? [])
    add({
      key: `note-${n.id}`,
      group: "Notes",
      title: n.title,
      second: join(n.kind === "list" && n.total ? `${n.left} left` : n.snippet, n.shared && "Shared with you") || "Note",
      lead: mark("notes", n.kind === "list" ? ListChecks : undefined),
      to: n.url,
    });
  for (const { file, breadcrumb, snippet } of files) {
    // An app's own file: only by its name. What is in it, the app itself finds.
    const kind = file.source_kind === "item" ? (itemLook(file.filename)?.kind ?? file.filename.split(".").pop() ?? "") : null;
    if (kind && !says(file.filename.replace(/\.[^.]+$/, ""), query)) continue;
    add({
      key: `file-${file.id}`,
      group: "Files",
      title: kind ? file.filename.replace(/\.[^.]+$/, "") : file.filename,
      second: kind ? breadcrumb || "File" : snippet ? <Html html={sanitizeSnippet(snippet)} /> : breadcrumb || "File",
      lead: kind ? mark(kind) : mark("files", fileIcon(file)),
      file,
    });
  }
  for (const h of chats)
    add({
      key: `chat-${h.message_id}`,
      group: "Chats",
      title: h.conversation_title || "Untitled chat",
      second: h.snippet ? <Html html={chatWords(h.snippet)} /> : "Chat",
      lead: mark("chat", MessagesSquare),
      to: `/chat/${h.conversation_id}#m-${h.message_id}`,
      end: h.access === "owner" ? ago(h.created_at) : "Shared",
    });
  for (const m of d?.mail ?? []) add({ key: `mail-${m.id}`, group: "Mail", title: m.subject, second: join(m.from, day(new Date(m.at))), lead: mark("mail"), to: m.url });
  for (const s of spaces)
    s.hits.slice(0, 4).forEach((h, i) =>
      add({
        key: `space-${s.workspace_id}-${h.item_id ?? h.ref_id ?? i}`,
        group: "Workspaces",
        title: h.title || "Untitled",
        second: h.snippet ? <Html html={sanitizeSnippet(h.snippet)} /> : join(s.workspace_title, itemKindWord(h.kind)),
        lead: mark("workspaces", LayoutGrid),
        to: h.item_id ? `/workspaces/${s.workspace_id}?item=${h.item_id}` : `/workspaces/${s.workspace_id}`,
        end: h.snippet ? s.workspace_title : undefined,
      }),
    );
  for (const p of d?.porch ?? []) add({ key: `porch-${p.id}`, group: "Porch", title: p.title, second: p.subtitle.replace(/ · /g, ", ") || "Porch", lead: p.thumb ? <span className="bx-face"><img src={p.thumb} alt="" /></span> : mark("porch"), to: p.url });
  for (const t of d?.tags ?? [])
    add({
      key: `tag-${t.id}`,
      group: "Tags",
      title: t.name,
      second: t.count ? `${t.count} ${t.count === 1 ? "thing" : "things"} with this tag` : "Tag",
      lead: <span className="bx-dot" style={{ background: tagColor(t) }} aria-hidden />,
      to: t.url,
    });
  return out;
}

/** The first few: what is called like it, then the best of each kind. */
export function firstOf(all: Mine[], most: number): Mine[] {
  if (all.length <= most + 1) return all;
  const count: Record<string, number> = {};
  const take = (m: Mine, limit: number) => (count[m.group] = (count[m.group] ?? 0) + 1) <= limit;
  const named = all.filter((m) => m.named && take(m, 3)).slice(0, most);
  const rest = all.filter((m) => !named.includes(m) && take(m, 2)).slice(0, most - named.length);
  return [...named, ...rest];
}
