import { API_BASE_URL, apiClient, authHeader } from "@/api/client";

/** Which new email makes a sound. Newsletters and receipts only with "all". */
export type NotifyAbout = "people" | "all" | "none";

export interface MailAccount {
  id: string;
  email: string;
  /** Your own short name for it, or empty. */
  name: string;
  /** What it's called where there's room for a word: your name for it, or one made
   *  from its address that tells it apart from your others. */
  short: string;
  display_name: string;
  color: string;
  provider: string;
  signature: string;
  notify_about: NotifyAbout;
  status: "syncing" | "ok" | "error";
  status_detail: string;
  last_sync_at: string | null;
  pinned: boolean;
}

export interface MailFolder {
  id: string;
  account_id: string;
  name: string;
  role: string;
  unread: number;
}

export interface AiSearchStatus {
  ready: boolean;
  on: boolean;
  local: boolean;
  provider: string;
  model: string;
  indexed: number;
  total: number;
}

export interface MailLabel {
  id: string;
  name: string;
  color: string;
  unread: number;
  /** Its mailbox folder hasn't been copied here yet. */
  fetching?: boolean;
}

export type RuleKind = "from" | "domain" | "subject";

export interface MailRule {
  id: string;
  label_id: string;
  kind: RuleKind;
  value: string;
}

export interface Person {
  name: string;
  addr: string;
}

export interface ThreadRow {
  account_id: string;
  key: string;
  subject: string;
  snippet: string;
  from: Person;
  at: string;
  count: number;
  unread: number;
  starred: boolean;
  attachments: boolean;
  /** The first few real attachments, newest email first, for the names on the list. */
  files?: ListFile[];
  /** How many there are in all. */
  files_total?: number;
  labels: string[];
  summary: string;
  needs_reply: boolean;
  /** Who it's from: a person, a newsletter, a receipt or something else. Null: not looked at yet. */
  kind: MailKind | null;
  /** They're waiting for your answer. */
  waiting: boolean;
  /** You asked, and nobody has answered yet. */
  owed: boolean;
  to?: Person[] | null;
  /** When it comes back, while it's put off. */
  later?: string | null;
  /** It was put off, and now it's back. */
  back?: boolean;
  /** The one thing you'd open a receipt for: how much, or where the parcel is. */
  tag?: string | null;
  /** In a search: which folder it's in, and the words around what you typed. */
  place?: string | null;
  excerpt?: string | null;
  // Found by what it means rather than the words you typed.
  related?: boolean;
}

export type MailKind = "person" | "news" | "receipt" | "other";

/** Newsletters, or receipts: one line you open. */
export interface FoldedLine {
  kind: "news" | "receipt";
  total: number;
  unread: number;
  at: string;
  names: string[];
}

export interface InboxPage {
  waiting: ThreadRow[];
  new: ThreadRow[];
  folded: FoldedLine[];
  earlier: ThreadRow[];
  next: string | null;
}

/** Something in an email worth keeping, ready for one tap. */
export interface Fact {
  key: string;
  kind: "event" | "task" | "phone" | "file";
  words: string;
  done: boolean;
  id: string | null;
  url: string | null;
}

export interface MailAttachment {
  part: number;
  name: string;
  mime: string;
  size: number;
}

/** An attachment as the list knows it: enough to open it without opening the email. */
export interface ListFile extends MailAttachment {
  message_id: string;
}

export type InviteAnswer = "going" | "maybe" | "declined";

export interface MailInvite {
  method: string;
  uid: string;
  title: string;
  start: string;
  end: string | null;
  all_day: boolean;
  zone_sure: boolean;
  location: string;
  organizer: Person | null;
  attendees: (Person & { said: string })[];
  repeats: boolean;
  cancelled: boolean;
  answer: InviteAnswer | null;
  event_url: string | null;
}

export interface KnownPerson {
  name: string;
  photo: string | null;
}

export interface Message {
  id: string;
  message_id: string;
  subject: string;
  from: Person;
  to: Person[];
  cc: Person[];
  at: string;
  text: string;
  html: string;
  attachments: MailAttachment[];
  unsubscribe: string;
  seen: boolean;
  starred: boolean;
  remote_images: boolean;
  /** Its HTML was too big to show safely, so `text` is shown instead. */
  html_clipped?: boolean;
  reply_to: string;
  invite: MailInvite | null;
  /** Your reply, sent from here and not gone yet (or it couldn't go). Null once sent. */
  outgoing?: { id: string; status: "waiting" | "sending" | "failed"; error: string } | null;
}

export interface Conversation {
  account_id: string;
  key: string;
  subject: string;
  messages: Message[];
  labels: string[];
  snoozed_until: string | null;
  summary: string;
  kind: MailKind | null;
  waiting: boolean;
  owed: boolean;
  /** The folders it's in ("inbox", "archive", "spam"…). */
  places: string[];
  /** Short answers to start from. Never sent by themselves. */
  starters: string[];
  /** It's from a list that can be asked to stop. */
  can_stop: boolean;
  facts: Fact[];
}

/** What "Stop these" did, or what's left for you to do. */
export interface Stopped {
  way: "done" | "mail" | "link" | "none";
  letter?: { to: string; subject: string; text: string };
  host?: string;
  link?: string;
  put_away: ThreadRef[];
  from: Person;
}

export interface DraftRow {
  /** Null for one started in another mail app: `message_id` instead. */
  id: string | null;
  message_id: string | null;
  account_id: string;
  thread_key: string;
  to: string;
  subject: string;
  snippet: string;
  at: string;
  device: string;
  files: number;
  reply: boolean;
  version: number;
  /** It has a time to go, or it couldn't go. */
  going: { id: string; status: "waiting" | "sending" | "failed"; at: string; error: string } | null;
}

export interface DraftFile {
  id: string;
  name: string;
  mime: string;
  size: number;
}

/** One draft, as the server keeps it for all your devices. */
export interface ServerDraft {
  id: string;
  /** Who's behind the addresses in it, by address in small letters. */
  names?: Record<string, string>;
  version: number;
  device: string;
  updated_at: string;
  account_id: string;
  reply_to: string | null;
  forward_of: string | null;
  thread_key: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  html: string;
  from_alias: string;
  files: DraftFile[];
  from_files: { id: string; name: string }[];
}

export interface DraftSave {
  base: number;
  device: string;
  account_id: string;
  reply_to: string | null;
  forward_of: string | null;
  thread_key: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  html: string;
  text: string;
  from_alias: string;
  from_files: string[];
}

export interface MailAnswer {
  answer: string;
  sources: { account_id: string; key: string; subject: string; from: Person; at: string; cited: boolean }[];
  hint?: string;
}

export interface ServerSettings {
  host: string;
  port: number;
  security: "ssl" | "starttls";
}

export type ThreadAction = "read" | "unread" | "star" | "unstar" | "archive" | "trash" | "spam" | "inbox" | "no_reply" | "not_owed";

export interface FailedSend {
  id: string;
  subject: string;
  error: string;
  draft_id: string | null;
}

/** An email of yours that hasn't gone yet: held back for undo, going, or being tried again. */
export interface OutgoingSend {
  id: string;
  subject: string;
  to: string[];
  status: "waiting" | "sending";
  send_at: string;
  /** Set once a try has failed and another is coming. */
  error: string;
  can_undo: boolean;
  /** You picked a time for it. */
  later: boolean;
}

/** Split: the list beside the open email. Full: the list across the whole width. */
export type MailLayout = "split" | "full";

export interface MailSettings {
  sorting: { provider_id: string; model_id: string } | null;
  layout: MailLayout;
  /** How long a sent email is held back so it can be undone. */
  undo_seconds: number;
  /** Where a reply is written: in the conversation, next to the newest email, or in a window of its own. */
  reply_in?: "window" | "inline";
  /** Which end of a conversation the newest email is at. */
  newest?: "top" | "bottom";
  /** What a short swipe to the left does. A long one always deletes. */
  swipe: "later" | "delete";
  /** You've answered whether AI may sort your mail. */
  asked: boolean;
}

export interface ThreadQuery {
  account?: string;
  role?: string;
  folder?: string;
  label?: string;
  needs_reply?: boolean;
  kind?: "news" | "receipt";
  has_file?: boolean;
  people?: boolean;
  q?: string;
  before?: string;
}

export interface ThreadRef {
  account_id: string;
  key: string;
}

const refOf = ({ account_id, key }: ThreadRef): ThreadRef => ({ account_id, key });

export const mailApi = {
  async overview() {
    return (await apiClient.get<{ accounts: MailAccount[]; folders: MailFolder[]; labels: MailLabel[]; sorting: boolean; needs_reply: number; owed: number; later: number; drafts: number; failed: FailedSend[]; outgoing?: OutgoingSend[] }>("/mail/overview")).data;
  },
  async inbox(query: { account?: string; before?: string }) {
    return (await apiClient.get<InboxPage>("/mail/inbox", { params: query })).data;
  },
  async threads(query: ThreadQuery) {
    return (await apiClient.get<{ threads: ThreadRow[]; next: string | null }>("/mail/threads", { params: query })).data;
  },
  async conversation(accountId: string, key: string) {
    return (await apiClient.get<Conversation>(`/mail/threads/${accountId}/${key}`)).data;
  },
  async act(accountId: string, key: string, action: ThreadAction) {
    await apiClient.post(`/mail/threads/${accountId}/${key}/action`, { action });
  },
  /** Survives the page closing, which an ordinary request doesn't. */
  actAsPageCloses(accountId: string, key: string, action: ThreadAction) {
    void fetch(`${API_BASE_URL}/mail/threads/${accountId}/${key}/action`, {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json", ...authHeader() },
      body: JSON.stringify({ action }),
    }).catch(() => undefined);
  },
  /** One action on several conversations, as one change for the mailbox. */
  async actMany(rows: ThreadRef[], action: ThreadAction) {
    if (rows.length === 1) return mailApi.act(rows[0].account_id, rows[0].key, action);
    await apiClient.post("/mail/threads/action", { threads: rows.map(refOf), action });
  },
  actManyAsPageCloses(rows: ThreadRef[], action: ThreadAction) {
    if (rows.length === 1) return mailApi.actAsPageCloses(rows[0].account_id, rows[0].key, action);
    void fetch(`${API_BASE_URL}/mail/threads/action`, {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json", ...authHeader() },
      body: JSON.stringify({ threads: rows.map(refOf), action }),
    }).catch(() => undefined);
  },
  async labelMany(rows: ThreadRef[], labelId: string) {
    if (rows.length === 1) return mailApi.setThreadLabel(rows[0].account_id, rows[0].key, labelId, true);
    await apiClient.put(`/mail/labels/${labelId}/threads`, { threads: rows.map(refOf) });
  },
  /** Everything unread in a place, including what hasn't loaded on screen. */
  async markAllRead(place: { role?: string; account?: string; labels?: string[] }) {
    return (await apiClient.post<{ marked: number }>("/mail/mark-all-read", place)).data.marked;
  },
  async addLabel(name: string, color: string) {
    return (await apiClient.post<MailLabel>("/mail/labels", { name, color })).data;
  },
  async editLabel(id: string, patch: { name?: string; color?: string }) {
    await apiClient.patch(`/mail/labels/${id}`, patch);
  },
  async removeLabel(id: string) {
    await apiClient.delete(`/mail/labels/${id}`);
  },
  async setThreadLabel(accountId: string, key: string, labelId: string, on: boolean) {
    const url = `/mail/threads/${accountId}/${key}/labels/${labelId}`;
    await (on ? apiClient.put(url) : apiClient.delete(url));
  },
  async rules() {
    return (await apiClient.get<{ rules: MailRule[] }>("/mail/rules")).data.rules;
  },
  async previewRule(kind: RuleKind, value: string) {
    return (await apiClient.post<{ conversations: number }>("/mail/rules/preview", { kind, value })).data;
  },
  async addRule(body: { kind: RuleKind; value: string; label_id: string; apply_existing: boolean; thread?: { account_id: string; key: string } }) {
    return (await apiClient.post<MailRule>("/mail/rules", body)).data;
  },
  async removeRule(id: string) {
    await apiClient.delete(`/mail/rules/${id}`);
  },
  async aiSearch() {
    return (await apiClient.get<AiSearchStatus>("/mail/admin/ai-search")).data;
  },
  async setAiSearch(on: boolean) {
    return (await apiClient.put<AiSearchStatus>("/mail/admin/ai-search", { on })).data;
  },
  async setup(email: string) {
    const { data } = await apiClient.get<{ known: boolean; provider?: string; note?: string; imap?: ServerSettings; smtp?: ServerSettings }>("/mail/setup", { params: { email } });
    return data;
  },
  async addAccount(body: Record<string, unknown>) {
    return (await apiClient.post<MailAccount>("/mail/accounts", body)).data;
  },
  async editAccount(id: string, patch: Partial<Pick<MailAccount, "name" | "display_name" | "color" | "signature" | "notify_about">> & { password?: string }) {
    return (await apiClient.patch<MailAccount>(`/mail/accounts/${id}`, patch)).data;
  },
  async removeAccount(id: string) {
    await apiClient.delete(`/mail/accounts/${id}`);
  },
  async send(body: { account_id: string; to: string[]; cc: string[]; bcc: string[]; subject: string; text: string; html?: string; reply_to_message?: string; forward_of?: string; file_ids?: string[]; from_alias?: string; draft_id?: string; draft_files?: string[]; send_at?: string }) {
    return (await apiClient.post<{ id: string; undo_seconds: number; send_at: string; later: boolean }>("/mail/send", body)).data;
  },
  async drafts(account?: string) {
    return (await apiClient.get<{ drafts: DraftRow[] }>("/mail/drafts", { params: { account } })).data.drafts;
  },
  async getDraft(id: string) {
    return (await apiClient.get<ServerDraft>(`/mail/drafts/${id}`)).data;
  },
  async saveDraft(id: string, body: DraftSave) {
    return (await apiClient.put<{ id: string; version: number; updated_at: string }>(`/mail/drafts/${id}`, body)).data;
  },
  /** Survives the page closing. Words only, and only as much as a closing page may send. */
  saveDraftAsPageCloses(id: string, body: DraftSave) {
    void fetch(`${API_BASE_URL}/mail/drafts/${id}`, {
      method: "PUT",
      keepalive: true,
      headers: { "Content-Type": "application/json", ...authHeader() },
      body: JSON.stringify(body),
    }).catch(() => undefined);
  },
  async throwAwayDraft(id: string) {
    await apiClient.delete(`/mail/drafts/${id}`);
  },
  async restoreDraft(id: string) {
    return (await apiClient.post<ServerDraft>(`/mail/drafts/${id}/restore`)).data;
  },
  /** A draft started in another mail app, to carry on with here. */
  async carryOnDraft(messageId: string) {
    return (await apiClient.post<ServerDraft>(`/mail/messages/${messageId}/draft`)).data;
  },
  async addDraftFile(id: string, base: number, file: File) {
    const form = new FormData();
    form.append("upload", file, file.name || "Pasted file");
    form.append("base", String(base));
    return (await apiClient.post<{ file: DraftFile; version: number }>(`/mail/drafts/${id}/files`, form, { headers: { "Content-Type": "multipart/form-data" } })).data;
  },
  async dropDraftFile(id: string, base: number, fileId: string) {
    return (await apiClient.delete<{ version: number }>(`/mail/drafts/${id}/files/${fileId}`, { params: { base } })).data;
  },
  async retrySend(id: string) {
    await apiClient.post(`/mail/send/${id}/retry`);
  },
  async dismissSend(id: string) {
    await apiClient.post(`/mail/send/${id}/dismiss`);
  },
  async people(q: string) {
    return (await apiClient.get<{ people: Person[] }>("/mail/people", { params: { q } })).data.people;
  },
  async draft(body: { provider_id: string; model_id: string; account_id: string; thread_key?: string; instruction?: string; subject: string; words?: string; way?: "shorter" | "warmer" }) {
    return (await apiClient.post<{ text: string }>("/mail/draft", body)).data;
  },
  async rsvp(messageId: string, answer: InviteAnswer) {
    return (await apiClient.post<{ answer: InviteAnswer; event_url: string | null; told_organiser: boolean }>(`/mail/messages/${messageId}/rsvp`, { answer })).data;
  },
  async removeCancelled(messageId: string) {
    await apiClient.post(`/mail/messages/${messageId}/remove-cancelled`);
  },
  /** Today's one tap on a booking found in your mail: an all-day event for its days. */
  async bookingToCalendar(messageId: string) {
    return (await apiClient.post<{ url: string }>(`/mail/bookings/${messageId}/calendar`)).data;
  },
  /** Not shown on Today again. */
  async dismissBooking(messageId: string) {
    await apiClient.post(`/mail/bookings/${messageId}/dismiss`);
  },
  async eventDraft(accountId: string, key: string, body: { provider_id: string; model_id: string; today: string }) {
    return (await apiClient.post<{ title: string; date: string; time: string; end_time: string; location: string }>(`/mail/threads/${accountId}/${key}/event-draft`, body)).data;
  },
  async addEvent(accountId: string, key: string, body: { title: string; start: string; end?: string; all_day: boolean; location: string }) {
    return (await apiClient.post<{ url: string }>(`/mail/threads/${accountId}/${key}/event`, body)).data;
  },
  /** The AI's reading of what there is to do (a bill: who, how much, by when). */
  async taskDraft(accountId: string, key: string, body: { provider_id: string; model_id: string; today: string }) {
    return (await apiClient.post<{ title: string; due: string; amount: string; note: string }>(`/mail/threads/${accountId}/${key}/task-draft`, body)).data;
  },
  async addTask(accountId: string, key: string, body?: { title: string; due?: string; note?: string }) {
    return (await apiClient.post<{ title: string }>(`/mail/threads/${accountId}/${key}/task`, body)).data;
  },
  async addContact(name: string, addr: string) {
    await apiClient.post("/mail/contacts", { name, addr });
  },
  async knownPeople(addrs: string[]) {
    return (await apiClient.post<{ people: Record<string, KnownPerson> }>("/mail/known-people", { addrs })).data.people;
  },
  async attachmentBlob(messageId: string, part: number) {
    return (await apiClient.get<Blob>(`/mail/messages/${messageId}/attachments/${part}`, { responseType: "blob" })).data;
  },
  async attachmentPreview(messageId: string, part: number) {
    return (await apiClient.get<ArrayBuffer>(`/mail/messages/${messageId}/attachments/${part}/preview`, { responseType: "arraybuffer" })).data;
  },
  async saveAttachment(messageId: string, part: number) {
    return (await apiClient.post<{ id: string; filename: string }>(`/mail/messages/${messageId}/attachments/${part}/save`)).data;
  },
  /** Out of the way until then. Null: back now. */
  async later(rows: ThreadRef[], until: Date | null) {
    await apiClient.put("/mail/later", { threads: rows.map(refOf), until: until?.toISOString() ?? null });
  },
  /** "This is a person": for this sender, from now on. `forget` takes it back. */
  async setSender(addr: string, kind: MailKind, forget = false) {
    await apiClient.put("/mail/senders", { addr, kind, forget });
  },
  async stopThese(accountId: string, key: string) {
    return (await apiClient.post<Stopped>(`/mail/threads/${accountId}/${key}/stop`)).data;
  },
  async keepThese(addr: string) {
    await apiClient.post("/mail/senders/keep", { addr });
  },
  async putAwayFolded(kind: "news" | "receipt", account: string | undefined, until: Date) {
    return (await apiClient.post<{ put_away: number }>("/mail/folded/put-away", { kind, account: account ?? null, until: until.toISOString() })).data.put_away;
  },
  async takeFact(accountId: string, key: string, fact: string) {
    return (await apiClient.post<{ id: string; url: string | null }>(`/mail/threads/${accountId}/${key}/facts`, { key: fact })).data;
  },
  async takeFactBack(id: string) {
    await apiClient.delete(`/mail/facts/${id}`);
  },
  async ask(body: { question: string; provider_id: string; model_id: string; account_id?: string }) {
    return (await apiClient.post<MailAnswer>("/mail/ask", body)).data;
  },
  async settings() {
    return (await apiClient.get<MailSettings>("/mail/settings")).data;
  },
  async setSorting(choice: { provider_id?: string; model_id?: string }) {
    return (await apiClient.put<MailSettings>("/mail/settings", choice)).data;
  },
  async setLayout(layout: MailLayout) {
    return (await apiClient.put<MailSettings>("/mail/settings/layout", { layout })).data;
  },
  async setReplyIn(reply_in: "window" | "inline") {
    return (await apiClient.put<MailSettings>("/mail/settings/reply", { reply_in })).data;
  },
  async setNewest(newest: "top" | "bottom") {
    return (await apiClient.put<MailSettings>("/mail/settings/newest", { newest })).data;
  },
  async setSwipe(swipe: "later" | "delete") {
    return (await apiClient.put<MailSettings>("/mail/settings/swipe", { swipe })).data;
  },
  async setUndo(seconds: number) {
    return (await apiClient.put<MailSettings>("/mail/settings/undo", { seconds })).data;
  },
  async undoSend(id: string) {
    return (await apiClient.delete<{ undone: boolean; draft_id: string | null }>(`/mail/send/${id}`)).data;
  },
  async images(urls: string[]) {
    return (await apiClient.post<{ images: Record<string, string> }>("/mail/images", { urls })).data.images;
  },
  // With an account and no thread: only that mailbox.
  async download(messageId: string, part: number, name: string) {
    const { data } = await apiClient.get<Blob>(`/mail/messages/${messageId}/attachments/${part}`, { responseType: "blob" });
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url;
    a.download = name || "attachment";
    a.rel = "noopener";
    a.style.display = "none";
    // On the page while it's clicked: some browsers ignore a link that isn't.
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    // Long enough for a big file to be handed over before the copy is let go.
    window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
  },
};

/** "Sam Taylor" or the part before the @. */
export function personName(p: Person): string {
  return p.name || p.addr.split("@")[0] || "Unknown";
}

/** The subject without the Re: and Fwd: in front, which the conversation already says. */
export function subjectOf(subject: string): string {
  return subject.replace(/^(?:\s*(?:re|fwd?|aw|sv|antw|wg)\s*(?:\[\d+\])?\s*:)+\s*/i, "") || subject.trim() || "No subject";
}

/** What an email says, past its "Hi Claire,": that's no news in a list. */
export function pastHello(words: string): string {
  return words.replace(/^\s*(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))\b[^,.!?:\n]{0,40}[,!]\s+(?=\S)/i, "").replace(/^\p{Ll}/u, (c) => c.toUpperCase());
}

/** 9:41 am today, Tue this week, 3 Nov this year, otherwise with the year. */
export function shortWhen(iso: string): string {
  const at = new Date(iso);
  const now = new Date();
  if (at.toDateString() === now.toDateString()) return at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const days = (now.getTime() - at.getTime()) / 86_400_000;
  if (days < 6) return at.toLocaleDateString([], { weekday: "short" });
  if (at.getFullYear() === now.getFullYear()) return at.toLocaleDateString([], { day: "numeric", month: "short" });
  return at.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
}
