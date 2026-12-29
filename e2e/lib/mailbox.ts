// A made-up mailbox in the page itself: what Mail asks its server, answered here, so no
// spec needs a real mailbox and nothing is ever sent. Each spec says only what it's about.
import type { Page, Route } from "@playwright/test";

export const ACCOUNT = "11111111-1111-4111-8111-111111111111";
export const ME = { name: "Me", addr: "me@example.com" };
export const SAM = { name: "Sam", addr: "sam@example.com" };
type Person = typeof ME;

export interface FakeRow {
  key: string;
  subject: string;
  from: Person;
  /** inbox, archive, trash, spam, sent, owed… */
  place: string;
  unread: number;
  waiting: boolean;
  [more: string]: unknown;
}

export interface FakeMessage {
  id: string;
  from: Person;
  text: string;
  html: string;
  at: string;
  [more: string]: unknown;
}

export const row = (key: string, subject: string, more: Partial<FakeRow> = {}): FakeRow => ({
  account_id: ACCOUNT, key, subject, snippet: "Hello there", from: SAM, at: "2026-11-05T01:00:00+00:00", count: 1, unread: 0, starred: false, attachments: false,
  labels: [], summary: "", needs_reply: false, kind: "person", waiting: false, owed: false, place: "inbox", ...more,
});

export const messageId = (key: string) => `33333333-3333-4333-8333-${key.padStart(12, "0")}`;

export const message = (key: string, more: Partial<FakeMessage> = {}): FakeMessage => ({
  id: messageId(key), message_id: `<${key}@example.com>`, subject: "", from: SAM, to: [ME], cc: [], at: "2026-11-05T01:00:00+00:00", text: "Hello", html: "", attachments: [],
  unsubscribe: "", seen: true, starred: false, remote_images: false, reply_to: "", invite: null, outgoing: null, ...more,
});

export const label = (id: string, name: string, more: object = {}) => ({ id, name, color: "#4F9DA6", unread: 0, fetching: false, ...more });

export interface FakeMail {
  rows: FakeRow[];
  labels: object[];
  /** One line each: `{ kind: "news", total, unread, at, names }`. */
  folded: object[];
  settings: Record<string, unknown>;
  overview: Record<string, unknown>;
  /** What an open conversation holds. */
  messages: (r: FakeRow) => FakeMessage[];
  conversation: (r: FakeRow) => object;
  /** Answers first. True: it did. */
  first: (r: Route, path: string, url: URL) => Promise<boolean> | boolean;
}

export async function fakeMail(page: Page, given: Partial<FakeMail>) {
  const state = {
    rows: given.rows ?? [],
    /** Every change asked of the server, in order. */
    acted: [] as { action: string; keys: string[] }[],
    later: [] as { until: string | null; keys: string[] }[],
    labelled: [] as { label: string; keys: string[] }[],
    markedAll: [] as unknown[],
    settings: { sorting: null, layout: "split", undo_seconds: 10, reply_in: "inline", newest: "top", swipe: "later", asked: true, ...given.settings } as Record<string, unknown>,
    chosen: [] as string[],
    opened: [] as string[],
    drafts: new Map<string, Record<string, unknown>>(),
    thrownAway: [] as string[],
    sent: [] as Record<string, unknown>[],
    undone: [] as string[],
  };
  const act = (keys: string[], action: string) => {
    state.acted.push({ action, keys });
    if (["archive", "trash", "spam", "inbox"].includes(action)) state.rows = state.rows.map((r) => (keys.includes(r.key) ? { ...r, place: action } : r));
    if (action === "read") state.rows = state.rows.map((r) => (keys.includes(r.key) ? { ...r, unread: 0 } : r));
  };
  let sends = 0;
  await page.route("**/api/mail/**", async (r) => {
    const url = new URL(r.request().url());
    const path = url.pathname.slice(url.pathname.indexOf("/mail/") + 5);
    const method = r.request().method();
    const json = (body: unknown, status = 200) => r.fulfill({ status, json: body });
    const nothing = () => r.fulfill({ status: 204 });
    const said = () => r.request().postDataJSON();
    const keysOf = (b: { threads: { key: string }[] }) => b.threads.map((t) => t.key);
    if (given.first && (await given.first(r, path, url))) return;

    if (path === "/overview") {
      return json({
        accounts: [{ id: ACCOUNT, email: ME.addr, name: "", short: "Example", display_name: "Me", color: "#4F7FE0", provider: "imap", signature: "", notify_about: "people", status: "ok", status_detail: "", last_sync_at: "2026-11-05T01:00:00+00:00", pinned: false }],
        folders: [], labels: given.labels ?? [], sorting: false, needs_reply: 0, owed: state.rows.filter((x) => x.place === "owed").length, later: 0, drafts: state.drafts.size, failed: [], outgoing: [], ...given.overview,
      });
    }
    if (path === "/settings" && method === "GET") return json(state.settings);
    if (path.startsWith("/settings") && method === "PUT") {
      const body = said() as Record<string, unknown>;
      state.chosen.push(JSON.stringify(body));
      state.settings = { ...state.settings, ...body, ...("seconds" in body && { undo_seconds: body.seconds }) };
      return json(state.settings);
    }
    // A row says where it is only in what you searched for.
    const bare = (x: FakeRow) => ({ ...x, place: "" });
    const here = (place: string) => state.rows.filter((x) => x.place === place);
    if (path === "/inbox") {
      const inbox = here("inbox");
      return json({ waiting: inbox.filter((x) => x.waiting).map(bare), new: inbox.filter((x) => !x.waiting && x.unread).map(bare), folded: given.folded ?? [], earlier: inbox.filter((x) => !x.waiting && !x.unread).map(bare), next: null });
    }
    if (path === "/threads" && method === "GET") {
      const q = url.searchParams.get("q")?.toLowerCase();
      const tag = url.searchParams.get("label");
      const kind = url.searchParams.get("kind");
      const threads = q ? state.rows.filter((x) => x.subject.toLowerCase().includes(q)).map((x) => ({ ...x, place: "Inbox" }))
        : (tag ? state.rows.filter((x) => (x.labels as string[]).includes(tag)) : here(url.searchParams.get("role") ?? "inbox").filter((x) => !kind || x.kind === kind)).map(bare);
      return json({ threads, next: null });
    }
    if (path === "/threads/action") { act(keysOf(said()), said().action); return nothing(); }
    if (path === "/later") {
      const keys = keysOf(said());
      state.later.push({ until: said().until, keys });
      state.rows = state.rows.map((x) => (keys.includes(x.key) ? { ...x, place: said().until ? "snoozed" : "inbox", later: said().until } : x));
      return nothing();
    }
    if (path === "/mark-all-read") { state.markedAll.push(said()); return json({ marked: 2 }); }
    const labelling = path.match(/^\/labels\/([^/]+)\/threads$/);
    if (labelling) {
      state.labelled.push({ label: labelling[1], keys: keysOf(said()) });
      state.rows = state.rows.map((x) => (keysOf(said()).includes(x.key) ? { ...x, place: "label", labels: [labelling[1]] } : x));
      return nothing();
    }
    if (path === "/rules" && method === "GET") return json({ rules: [] });
    if (path === "/known-people") return json({ people: {} });
    if (path === "/people") return json({ people: [] });
    if (path === "/drafts") return json({ drafts: [...state.drafts.values()].map((d) => ({ ...d, snippet: d.text, at: "2026-11-05T02:00:00+00:00", files: 0, message_id: null, going: null, reply: !!d.reply_to })) });
    const file = path.match(/^\/drafts\/([^/]+)\/files$/);
    if (file && method === "POST") {
      const d = state.drafts.get(file[1]) ?? { version: 0 };
      state.drafts.set(file[1], { ...d, version: Number(d.version) + 1 });
      return json({ file: { id: `f${Number(d.version)}`, name: /filename="([^"]+)"/.exec(r.request().postDataBuffer()?.toString("latin1") ?? "")?.[1] ?? "file", mime: "text/plain", size: 4 }, version: Number(d.version) + 1 });
    }
    const draft = path.match(/^\/drafts\/([^/]+)$/);
    if (draft) {
      const id = draft[1];
      if (method === "DELETE") { state.drafts.delete(id); state.thrownAway.push(id); return nothing(); }
      if (method === "PUT") {
        const version = Number(state.drafts.get(id)?.version ?? 0) + 1;
        state.drafts.set(id, { cc: "", bcc: "", ...said(), id, version, files: [], from_files: [], updated_at: "2026-11-05T02:00:00+00:00" });
        return json({ id, version, updated_at: "2026-11-05T02:00:00+00:00" });
      }
      return state.drafts.has(id) ? json(state.drafts.get(id)) : json({ detail: "That draft is gone." }, 404);
    }
    if (path === "/send") {
      const body = said() as Record<string, unknown>;
      state.sent.push(body);
      return json({ id: `44444444-4444-4444-8444-${String(++sends).padStart(12, "0")}`, undo_seconds: 10, send_at: body.send_at ?? new Date(Date.now() + 10_000).toISOString(), later: !!body.send_at });
    }
    const send = path.match(/^\/send\/([^/]+)$/);
    if (send && method === "DELETE") { state.undone.push(send[1]); return json({ undone: true, draft_id: [...state.drafts.keys()].at(-1) ?? null }); }
    const one = path.match(/^\/threads\/[^/]+\/([^/]+)(\/action)?$/);
    if (one?.[2]) { act([one[1]], said().action); return nothing(); }
    const found = one && state.rows.find((x) => x.key === one[1]);
    if (found && method === "GET") {
      state.opened.push(found.key);
      return json({
        account_id: ACCOUNT, key: found.key, subject: found.subject, labels: found.labels, snoozed_until: null, summary: "", kind: found.kind, waiting: found.waiting, owed: false, places: [found.place], starters: [], can_stop: false, facts: [],
        messages: given.messages?.(found) ?? [message(found.key, { subject: found.subject, from: found.from })], ...given.conversation?.(found),
      });
    }
    return json({});
  });
  return state;
}

/** An email on the list. */
export const email = (page: Page, words: string | RegExp) => page.locator(".em-rb").filter({ hasText: words }).first();
export const rail = (page: Page) => page.getByRole("navigation", { name: "Mail" });
export const reader = (page: Page) => page.getByRole("main", { name: "Email" });
export const notice = (page: Page, words: string | RegExp) => page.getByRole("status").filter({ hasText: words });
