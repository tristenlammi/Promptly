/**
 * How a project stands, for its row in the list: what the app's own sidebar says of it
 * (`app/ui/src/features/sidebar/model.ts`), from as much of its data as that takes.
 */
export interface Thread {
  id: string;
  project_id: string;
  title: string;
  status: "idle" | "running" | "needs_you" | "failed";
  updated_at: number;
  archived: boolean;
  unread: boolean;
  side_of?: string | null;
  helper?: { of: string; name?: string; task?: string } | null;
  waits_for?: string | null;
}

export interface Project {
  id: string;
  name: string;
  exists: boolean;
  icon?: string | null;
  last_opened_at: number;
  setup?: { main_thread?: string | null };
}

export interface Arranged {
  pinned: Record<string, number>;
  archived: Record<string, number>;
}

export type Tone = "missing" | "waiting" | "failed" | "running" | "unread" | "idle";

export interface Row {
  project: Project;
  tone: Tone;
  text: string;
  /** The chat the row leads to: the one that waits, else the project itself. */
  waiting: Thread | null;
  updated: number;
}

/** The chats of the browser side are in a project of this name, which no list shows. */
const BROWSER = "browser";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const numbers = (v: unknown) => (isObject(v) ? (Object.fromEntries(Object.entries(v).filter(([, n]) => typeof n === "number")) as Record<string, number>) : {});

export const readArranged = (v: unknown): Arranged => ({ pinned: numbers(isObject(v) ? v.pinned : null), archived: numbers(isObject(v) ? v.archived : null) });

const task = (t: Thread) => (t.helper?.name && t.title.startsWith(`${t.helper.name}: `) ? t.title.slice(t.helper.name.length + 2) : t.title || t.helper?.task || "");

function stand(p: Project, own: Thread[]): Row {
  const main = p.setup?.main_thread ?? null;
  const live = own.filter((t) => !t.archived && !t.side_of && t.project_id !== BROWSER).sort((a, b) => b.updated_at - a.updated_at);
  const asks = (t: Thread) => t.status === "needs_you" || (!!t.waits_for && t.status !== "failed");
  // A helper that waits makes the chat it works for wait: that is one thing, not two.
  const waiting = live.filter(asks);
  const running = live.filter((t) => t.status === "running" && !asks(t));
  const failed = live.find((t) => t.status === "failed" && (t.unread || t.id === main));
  const unread = live.filter((t) => t.unread && t.status === "idle");
  const chats = live.filter((t) => !t.helper && t.id !== main).length;
  const row = (tone: Tone, text: string): Row => ({ project: p, tone, text, waiting: waiting[0] ?? null, updated: live[0]?.updated_at ?? 0 });
  const called = (t: Thread) => (t.id === main ? "Main" : task(t));
  if (!p.exists) return row("missing", "Folder missing");
  if (waiting[0]) return row("waiting", waiting.length > 1 ? `${waiting.length} need you` : waiting[0].id === main ? "Needs you" : `Needs you: ${task(waiting[0])}`);
  if (running.length) return row("running", running.length > 1 ? `${running.length} working` : "Working");
  if (failed) return row("failed", `Failed: ${called(failed)}`);
  if (unread[0]) return row("unread", unread.length > 1 ? `${unread.length} to read` : `To read: ${called(unread[0])}`);
  return row("idle", chats > 0 ? `${chats} ${chats === 1 ? "chat" : "chats"}` : "Nothing running");
}

/** A computer's projects as its own list has them: the pinned ones, then the ones used last. Those
 *  put away are left out, unless something runs or waits in one, or it is looked for. */
export function rowsOf(projects: Project[], threads: Thread[], arranged: Arranged, query = ""): Row[] {
  const of = new Map<string, Thread[]>();
  for (const t of threads) of.set(t.project_id, [...(of.get(t.project_id) ?? []), t]);
  const pin = (p: Project) => arranged.pinned[p.id] ?? Infinity;
  const q = query.trim().toLowerCase();
  return projects
    .filter((p) => p.id !== BROWSER && (!q || p.name.toLowerCase().includes(q) || (of.get(p.id) ?? []).some((t) => !t.side_of && !t.archived && t.title.toLowerCase().includes(q))))
    .sort((a, b) => (pin(a) === pin(b) ? b.last_opened_at - a.last_opened_at : pin(a) - pin(b)))
    .map((p) => stand(p, of.get(p.id) ?? []))
    .filter((r) => q || !(r.project.id in arranged.archived) || r.tone === "running" || r.tone === "waiting");
}
