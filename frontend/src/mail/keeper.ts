import { uuid } from "@/utils/uuid";

import { mailApi, type DraftFile, type DraftSave, type ServerDraft } from "./api";

/** What a draft says, as this device has it. */
export interface Words {
  account_id: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  html: string;
  text: string;
  from_alias: string;
  from_files: { id: string; name: string }[];
}

/** What it answers. That never changes while you write. */
export interface Answers {
  reply_to?: string | null;
  forward_of?: string | null;
  thread_key?: string;
}

type Api = Pick<typeof mailApi, "saveDraft" | "getDraft" | "addDraftFile" | "dropDraftFile" | "saveDraftAsPageCloses">;

export type KeptState = "new" | "saving" | "saved" | "waiting";

const SAVE_AFTER = 1200;
const AGAIN_AFTER = 8000;
const PREFIX = "mail-writing:";
/** A copy on this device younger than this belongs to a window you're still writing in. */
const ASIDE_MS = 120_000;

/** Where you're writing, for "From your phone". */
export function thisDevice(agent = navigator.userAgent): string {
  if (/iPad|Tablet/i.test(agent)) return "your tablet";
  return /Android|iPhone|Mobile/i.test(agent) ? "your phone" : "your computer";
}

export const sameWords = (a: Words, b: Words): boolean =>
  a.account_id === b.account_id && a.to === b.to && a.cc === b.cc && a.bcc === b.bcc && a.subject === b.subject && a.html === b.html && a.from_alias === b.from_alias
  && a.from_files.map((f) => f.id).join() === b.from_files.map((f) => f.id).join();

export const wordsOf = (d: ServerDraft): Words => ({ account_id: d.account_id, to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, html: d.html, text: "", from_alias: d.from_alias, from_files: d.from_files });

interface Aside {
  words: Words;
  answers: Answers;
  version: number;
  at: number;
}

const body = (words: Words, answers: Answers, base: number, device: string): DraftSave => ({
  base, device, account_id: words.account_id, reply_to: answers.reply_to ?? null, forward_of: answers.forward_of ?? null, thread_key: answers.thread_key ?? "",
  to: words.to, cc: words.cc, bcc: words.bcc, subject: words.subject, html: words.html, text: words.text, from_alias: words.from_alias, from_files: words.from_files.map((f) => f.id),
});

const statusOf = (e: unknown) => (e as { response?: { status?: number } }).response?.status;
const theirsIn = (e: unknown) => (e as { response?: { data?: { detail?: { draft?: ServerDraft } } } }).response?.data?.detail?.draft;

/**
 * Keeps one draft on the server while you write it, so it's there on your other devices.
 *
 * Two devices at once lose nothing. Each save says which version it started from. If
 * another device saved in between, yours goes on under a new name beside the other one
 * (``onSplit``), and nothing is written over. With nothing unsaved here, the newer words
 * simply come in (``onNewer``).
 *
 * What hasn't reached the server is also on this device, until it has.
 */
export class DraftKeeper {
  id: string;
  version: number;
  files: DraftFile[];
  private kept: Words;
  private now: Words;
  private timer = 0;
  private line: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly opts: {
      id: string;
      version: number;
      words: Words;
      files: DraftFile[];
      answers: Answers;
      who: string;
      onState: (state: KeptState) => void;
      onNewer: (draft: ServerDraft) => void;
      /** It goes on as a draft of its own. ``other``: the one from the other device, if it's still there. */
      onSplit: (other: ServerDraft | null) => void;
      onFiles: (files: DraftFile[]) => void;
      onGone: () => void;
      api?: Api;
      device?: string;
    },
  ) {
    this.id = opts.id;
    this.version = opts.version;
    this.files = opts.files;
    this.kept = opts.words;
    this.now = opts.words;
  }

  private get api(): Api { return this.opts.api ?? mailApi; }
  private get device(): string { return this.opts.device ?? thisDevice(); }
  private get place(): string { return `${PREFIX}${this.opts.who}:${this.id}`; }

  get dirty(): boolean { return !sameWords(this.kept, this.now); }
  /** Something here that isn't only on the screen. */
  get exists(): boolean { return this.version > 0; }

  /** These words are what the server has (or what you started from): nothing to save. */
  settled(words: Words): void {
    this.kept = words;
    this.now = words;
  }

  changed(words: Words): void {
    this.now = words;
    if (this.closed || !this.dirty) return;
    this.aside();
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.save().catch(() => undefined), SAVE_AFTER);
  }

  /** One thing at a time, in order. */
  private queue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.line.then(job, job);
    this.line = next.catch(() => undefined);
    return next;
  }

  private aside(): void {
    try {
      localStorage.setItem(this.place, JSON.stringify({ words: this.now, answers: this.opts.answers, version: this.version, at: Date.now() } satisfies Aside));
    } catch {
      // No room, or no storage: the server still gets it.
    }
  }

  private forget(): void {
    try { localStorage.removeItem(this.place); } catch { /* the same */ }
  }

  /** What's written, on the server. ``force``: also when nothing changed (it has to be there to hold a file, or to be sent). */
  save(force = false): Promise<void> {
    window.clearTimeout(this.timer);
    return this.queue(() => this.write(force));
  }

  private async write(force: boolean): Promise<void> {
    if (this.closed || (!this.dirty && !(force && !this.exists))) return;
    const words = this.now;
    this.opts.onState("saving");
    try {
      const got = await this.api.saveDraft(this.id, body(words, this.opts.answers, this.version, this.device));
      this.version = got.version;
      this.kept = words;
      if (!this.dirty) this.forget();
      this.opts.onState("saved");
    } catch (e) {
      const status = statusOf(e);
      const theirs = theirsIn(e);
      if (status === 409 && theirs) {
        if (sameWords(wordsOf(theirs), words)) {
          this.version = theirs.version;
          this.kept = words;
          this.forget();
          this.opts.onState("saved");
          return;
        }
        await this.split(theirs);
        return;
      }
      if (status === 404 && this.exists) {
        await this.split(null);
        return;
      }
      this.aside();
      this.opts.onState("waiting");
      // Refused for what it is, not for the connection: the same again won't help.
      if (status === undefined || status >= 500) this.timer = window.setTimeout(() => void this.save().catch(() => undefined), AGAIN_AFTER);
      throw e;
    }
  }

  /** Yours goes on as a draft of its own, with its files. */
  private async split(other: ServerDraft | null): Promise<void> {
    const words = this.now;
    const from = { id: this.id, files: this.files };
    this.forget();
    this.id = uuid();
    this.version = 0;
    this.aside();
    const got = await this.api.saveDraft(this.id, body(words, this.opts.answers, 0, this.device));
    this.version = got.version;
    this.kept = words;
    if (!this.dirty) this.forget();
    this.files = [];
    if (other && from.files.length) {
      const { copyDraftFiles } = await import("./draftFiles");
      const copied = await copyDraftFiles(from.id, from.files, this.id, this.version).catch(() => null);
      if (copied) {
        this.files = copied.files;
        this.version = copied.version;
      }
    }
    this.opts.onFiles(this.files);
    this.opts.onState("saved");
    this.opts.onSplit(other);
  }

  addFile(file: File): Promise<void> {
    return this.queue(async () => {
      await this.write(true);
      const got = await this.api.addDraftFile(this.id, this.version, file);
      this.version = got.version;
      this.files = [...this.files, got.file];
      this.opts.onFiles(this.files);
    });
  }

  dropFile(fileId: string): Promise<void> {
    return this.queue(async () => {
      const got = await this.api.dropDraftFile(this.id, this.version, fileId);
      this.version = got.version;
      this.files = this.files.filter((f) => f.id !== fileId);
      this.opts.onFiles(this.files);
    });
  }

  /** Has another device written in it since? Only looked at with nothing unsaved here. */
  look(): Promise<void> {
    return this.queue(async () => {
      if (this.closed || !this.exists || this.dirty) return;
      try {
        const got = await this.api.getDraft(this.id);
        if (this.closed || this.dirty || got.version === this.version) return;
        this.version = got.version;
        this.files = got.files;
        this.opts.onFiles(got.files);
        this.opts.onNewer(got);
      } catch (e) {
        if (statusOf(e) === 404 && !this.closed && !this.dirty) this.opts.onGone();
      }
    });
  }

  /** The page is going: get the last words out while there's still time. */
  leaving(): void {
    if (this.closed || !this.dirty) return;
    this.aside();
    this.api.saveDraftAsPageCloses(this.id, body(this.now, this.opts.answers, this.version, this.device));
  }

  /** Sent, or thrown away: nothing of it stays on this device. */
  done(): void {
    this.closed = true;
    window.clearTimeout(this.timer);
    this.forget();
  }

  /** The box is closing, the draft stays. */
  async close(): Promise<void> {
    const saved = this.save().catch(() => undefined);
    await saved;
    this.closed = true;
    window.clearTimeout(this.timer);
  }
}

/** Words that never reached the server (no connection, the browser closed): they get there
 *  now. Beside what's there, if that has moved on. How many it brought back. */
export async function bringBackAsides(who: string, api: Pick<typeof mailApi, "saveDraft"> = mailApi, now = Date.now()): Promise<number> {
  let brought = 0;
  const start = `${PREFIX}${who}:`;
  const places = Object.keys(localStorage).filter((k) => k.startsWith(start));
  for (const place of places) {
    try {
      const kept = JSON.parse(localStorage.getItem(place) ?? "null") as Aside | null;
      if (!kept?.words) { localStorage.removeItem(place); continue; }
      if (now - kept.at < ASIDE_MS) continue;
      const id = place.slice(start.length);
      try {
        await api.saveDraft(id, body(kept.words, kept.answers, kept.version, thisDevice()));
      } catch (e) {
        const theirs = theirsIn(e);
        const status = statusOf(e);
        if (status === 409 && theirs && sameWords(wordsOf(theirs), kept.words)) { localStorage.removeItem(place); continue; }
        if (!((status === 409 && theirs) || (status === 404 && kept.version > 0))) continue;
        await api.saveDraft(uuid(), body(kept.words, kept.answers, 0, thisDevice()));
      }
      localStorage.removeItem(place);
      brought += 1;
    } catch {
      // Still no connection: it stays here for the next time.
    }
  }
  return brought;
}

const OLD = "mail-draft:";

/** Drafts from before they were kept on the server: they lived in one browser only. */
export async function moveOldDrafts(accounts: string[], api: Pick<typeof mailApi, "saveDraft"> = mailApi): Promise<number> {
  let moved = 0;
  for (const place of Object.keys(localStorage).filter((k) => k.startsWith(OLD))) {
    try {
      const was = JSON.parse(localStorage.getItem(place) ?? "{}") as Partial<Words>;
      const html = (was.html ?? "").replace(/<p>(\s|<br[^>]*>)*<\/p>/g, "");
      if (!html && !was.to && !was.subject) { localStorage.removeItem(place); continue; }
      const account = was.account_id ?? accounts[0];
      // Somebody else's, who signed in here before: not ours to move.
      if (!account || !accounts.includes(account)) continue;
      const answered = place.slice(OLD.length);
      const forward = /^fwd?:/i.test(was.subject ?? "");
      const words: Words = {
        account_id: account, to: was.to ?? "", cc: was.cc ?? "", bcc: was.bcc ?? "", subject: was.subject ?? "", html: was.html ?? "", from_alias: "", from_files: [],
        text: new DOMParser().parseFromString((was.html ?? "").replace(/<\/p>|<br[^>]*>/g, "$&\n"), "text/html").body.textContent?.trim() ?? "",
      };
      const answers: Answers = answered === "new" ? {} : forward ? { forward_of: answered } : { reply_to: answered };
      try {
        await api.saveDraft(uuid(), body(words, answers, 0, thisDevice()));
      } catch (e) {
        if (statusOf(e) !== 404) throw e;
        // The email it answered isn't there any more: the words still are.
        await api.saveDraft(uuid(), body(words, {}, 0, thisDevice()));
      }
      localStorage.removeItem(place);
      moved += 1;
    } catch {
      // Next time.
    }
  }
  return moved;
}
