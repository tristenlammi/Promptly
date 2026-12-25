// Tabs between a person's own devices, for the browser in Promptly for Windows and the Android
// app: a tab sent to one of them, what is open on the others, and the pins, groups and settings
// that are the same on every computer. The whole contract is app/docs/browser-sync.md; the older
// way, for browsers with the extension, is browsersync.ts. No browser APIs in here.
//
// Its own key, made from the personal vault's. A device keeps this one when its vault locks, so
// a tab can arrive at any time; it opens these records and nothing else, no item and no history.
import { ApiError, OfflineError } from "./api";
import { b64u, fromB64u, fromUtf8, utf8 } from "./bytes";
import { isWebUrl, MAX_TITLE } from "./browsersync";
import { aad, bucketFor, open, pad, seal, unpad } from "./format";
import { liveUrl, type LiveSocket } from "./live";
import { hkdf } from "./primitives";

export type TabKind = "sent" | "open" | "shared";
export type TabKey = { key: CryptoKey; scope: string };

export const TABS_INFO = "promptly-pw/v1/browser-tabs";
const TABS_FIELD = "browser-tabs";

/** The server's limits, less a blob's own bytes: what is padded must fit the bucket. */
export const MAX_SENT = 64 * 1024 - 4;
export const MAX_OPEN = 256 * 1024 - 4;
export const MAX_SHARED = 512 * 1024 - 4;
/** Sent in one go. */
export const MAX_SENT_TABS = 50;

/** 32 bytes. The device keeps them wrapped by the computer or phone itself. */
export function deriveTabsKey(personalVaultKey: Uint8Array, personalVaultId: string): Promise<Uint8Array> {
  return hkdf(personalVaultKey, utf8(personalVaultId), TABS_INFO);
}

export function tabAad(scope: string, kind: TabKind, device: string, slot: string): Uint8Array {
  return aad(scope, `${kind}:${device}:${slot}`, TABS_FIELD);
}

export async function sealTabs(k: TabKey, kind: TabKind, device: string, slot: string, value: unknown): Promise<string> {
  return b64u(await seal(k.key, pad(utf8(JSON.stringify(value))), tabAad(k.scope, kind, device, slot)));
}

export async function openTabs(k: TabKey, kind: TabKind, device: string, slot: string, blob: string): Promise<unknown> {
  return JSON.parse(fromUtf8(unpad(await open(k.key, fromB64u(blob), tabAad(k.scope, kind, device, slot)))));
}

// ---- Shapes -----------------------------------------------------------------------------

export type LinkTab = { url: string; title: string };
export type LinkGroup = { name: string; colour: string };
export type Sent = { v: 1; from: string; at: number; tabs: LinkTab[]; group?: LinkGroup };
export type OpenTab = LinkTab & { used?: number; pinned?: boolean; group?: number };
export type OpenTabs = { v: 1; name: string; at: number; tabs: OpenTab[]; groups: LinkGroup[]; left?: number };

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
const group = (g: unknown): LinkGroup | undefined => {
  const o = g as Partial<LinkGroup> | null | undefined;
  return o && typeof o === "object" ? { name: str(o.name, 60), colour: str(o.colour, 20) } : undefined;
};

/** Another of the person's own devices wrote it, but an address is still only opened if it's one. */
export function cleanSentTabs(p: unknown): Sent | null {
  const o = p as Partial<Sent> | null;
  if (!o || o.v !== 1) return null;
  const tabs = list(o.tabs)
    .filter((t) => isWebUrl(t.url))
    .slice(0, MAX_SENT_TABS)
    .map((t) => ({ url: t.url as string, title: str(t.title, MAX_TITLE) }));
  if (!tabs.length) return null;
  const g = group(o.group);
  return { v: 1, from: str(o.from, 60), at: num(o.at), tabs, ...(g ? { group: g } : {}) };
}

export function cleanOpenTabs(p: unknown): OpenTabs | null {
  const o = p as Partial<OpenTabs> | null;
  if (!o || o.v !== 1) return null;
  const groups = list(o.groups).map((g) => group(g)!);
  const tabs = list(o.tabs)
    .filter((t) => isWebUrl(t.url))
    .map((t) => ({
      url: t.url as string,
      title: str(t.title, MAX_TITLE),
      ...(num(t.used) ? { used: num(t.used) } : {}),
      ...(t.pinned === true ? { pinned: true } : {}),
      ...(Number.isInteger(t.group) && groups[t.group as number] ? { group: t.group as number } : {}),
    }));
  return { v: 1, name: str(o.name, 60), at: num(o.at), tabs, groups, ...(num(o.left) ? { left: num(o.left) } : {}) };
}

const bytes = (v: unknown): number => utf8(JSON.stringify(v)).length;

/** As much of the list as the server takes, the least recently used left out and counted. */
export function fitOpenTabs(p: OpenTabs, max = MAX_OPEN): OpenTabs {
  if (bytes(p) <= max) return p;
  const byUse = p.tabs.map((t, i) => [t.used ?? 0, i, bytes(t) + 1] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  // Room for the count of those left out.
  let room = max - bytes({ ...p, tabs: [], left: p.tabs.length });
  const keep = new Set<number>();
  for (const [, i, n] of byUse) {
    if (n > room) break;
    room -= n;
    keep.add(i);
  }
  return { ...p, tabs: p.tabs.filter((_, i) => keep.has(i)), left: (p.left ?? 0) + p.tabs.length - keep.size };
}

// ---- The server --------------------------------------------------------------------------

export type LinkDevice = { id: string; name: string; platform: string; kind: "computer" | "phone" | "browser"; ready: boolean; shares: boolean; last_seen_at: string | null; current: boolean };
type LookOut = {
  rev: number;
  me: string;
  devices: LinkDevice[];
  sent: { id: string; blob: string; created_at: string }[];
  more: boolean;
  shared: { part: string; rev: number; blob: string }[];
  parts: Record<string, number>;
};
export type Look = {
  rev: number;
  me: string;
  devices: LinkDevice[];
  /** `sent: null`: it doesn't open with this key, or holds nothing to open. */
  sent: { id: string; sent: Sent | null }[];
  more: boolean;
  shared: { part: string; rev: number; doc: unknown }[];
  parts: Record<string, number>;
};
export type Wrote = { rev: number; before: number };
export type Where = { server: string; token: string };

export class TabLink {
  constructor(
    private where: () => Promise<Where | null>,
    private key: TabKey | null,
    private fetcher: typeof fetch = (...a) => fetch(...a),
  ) {}

  private need(): TabKey {
    if (!this.key) throw new Error("nokey");
    return this.key;
  }

  private async ask<T>(method: string, path: string, body?: unknown): Promise<T> {
    const w = await this.where();
    if (!w) throw new ApiError(401, "not_connected");
    let res: Response;
    try {
      res = await this.fetcher(`${w.server}/api/browser-sync${path}`, {
        method,
        headers: { Authorization: `Bearer ${w.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      });
    } catch {
      throw new OfflineError();
    }
    if (res.status === 204) return undefined as T;
    const said = (await res.json().catch(() => null)) as { detail?: unknown } | null;
    if (!res.ok) throw new ApiError(res.status, said?.detail ?? null, Number(res.headers.get("Retry-After")) || undefined);
    return said as T;
  }

  /** Everything new since `since`. A shared part that doesn't open comes as `doc: null`, and must
   *  not be written over: this device's key isn't the one it was made with. */
  async look(since = 0): Promise<Look> {
    const r = await this.ask<LookOut>("GET", `?since=${since}`);
    const k = this.key;
    const opened = async (kind: TabKind, device: string, slot: string, blob: string) => (k ? await openTabs(k, kind, device, slot, blob).catch(() => null) : null);
    return {
      ...r,
      sent: await Promise.all(r.sent.map(async (s) => ({ id: s.id, sent: cleanSentTabs(await opened("sent", r.me, s.id, s.blob)) }))),
      shared: await Promise.all(r.shared.map(async (s) => ({ part: s.part, rev: s.rev, doc: await opened("shared", "", s.part, s.blob) }))),
    };
  }

  me = (body: { kind: "computer" | "phone"; install?: string; shares?: boolean }) => this.ask<void>("PUT", "/me", body);
  rename = (id: string, name: string) => this.ask<void>("PATCH", `/devices/${id}`, { name });

  async send(id: string, target: string, p: Sent): Promise<Wrote> {
    const good = cleanSentTabs(p);
    if (!good) throw new Error("Only web pages can be sent.");
    if (bytes(good) > MAX_SENT) throw new Error("That's too much to send at once.");
    return this.ask<Wrote>("POST", "/sent", { id, target, blob: await sealTabs(this.need(), "sent", target, id, good) });
  }

  received = (id: string) => this.ask<void>("DELETE", `/sent/${id}`);

  async others(): Promise<{ device: string; updated_at: string; open: OpenTabs }[]> {
    const k = this.need();
    const r = await this.ask<{ open: { device: string; blob: string; updated_at: string }[] }>("GET", "/open");
    const out = await Promise.all(r.open.map(async (o) => ({ device: o.device, updated_at: o.updated_at, open: cleanOpenTabs(await openTabs(k, "open", o.device, "", o.blob).catch(() => null)) })));
    return out.filter((o): o is { device: string; updated_at: string; open: OpenTabs } => !!o.open);
  }

  /** `device` is this one's own id: a list sealed for another wouldn't open there. */
  async putOpen(device: string, p: OpenTabs): Promise<Wrote> {
    return this.ask<Wrote>("PUT", "/open", { blob: await sealTabs(this.need(), "open", device, "", fitOpenTabs(p)) });
  }

  /** Null when somebody else wrote first: look, merge, and come back. */
  async putShared(part: string, base: number, doc: unknown): Promise<Wrote | null> {
    if (bucketFor(bytes(doc)) > MAX_SHARED + 4) throw new Error("too_big");
    try {
      return await this.ask<Wrote>("PUT", `/shared/${part}`, { base, blob: await sealTabs(this.need(), "shared", "", part, doc) });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) return null;
      throw e;
    }
  }

  forgetMine = () => this.ask<void>("DELETE", "/mine");
}

// ---- Being told ---------------------------------------------------------------------------

/** The live channel for tabs alone (backend/app/passwords/live.py): it needs no open vault, and
 *  hears a number when there is something to look at. One socket, and nothing asked in between. */
export class TabChannel {
  private ws: LiveSocket | null = null;
  private on = false;
  private wait = 2000;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private quiet: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private where: () => Promise<Where | null>,
    private heard: (rev: number) => void,
    /** The server no longer knows this device, or Passwords is off there. */
    private refused: () => void,
    private socket: (url: string) => LiveSocket = (u) => new WebSocket(u) as unknown as LiveSocket,
    private silence = 70_000,
  ) {}

  start(): void {
    if (this.on) return;
    this.on = true;
    this.wait = 2000;
    void this.connect();
  }

  stop(): void {
    this.on = false;
    clearTimeout(this.retry);
    clearTimeout(this.quiet);
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000);
  }

  private async connect(): Promise<void> {
    const w = await this.where().catch(() => null);
    // Not connected to a server yet: whoever connects it starts this again.
    if (!w) this.on = false;
    const url = w && liveUrl(w.server);
    if (!this.on || this.ws || !w || !url) return;
    let ws: LiveSocket;
    try {
      ws = this.socket(url);
    } catch {
      return this.later(this.wait);
    }
    this.ws = ws;
    const gone = (code: number) => {
      if (this.ws !== ws) return;
      this.ws = null;
      clearTimeout(this.quiet);
      if (!this.on) return;
      const no = code === 4401 || code === 4403;
      if (no) this.refused();
      // A little unevenly, so a server that comes back isn't asked by everybody at once.
      this.later(no ? 10 * 60_000 : this.wait * (0.75 + Math.random() / 2));
      this.wait = Math.min(5 * 60_000, this.wait * 2);
    };
    const alive = () => {
      clearTimeout(this.quiet);
      this.quiet = setTimeout(() => {
        ws.close(4000);
        gone(4000);
      }, this.silence);
    };
    ws.onopen = () => {
      ws.send(JSON.stringify({ token: w.token, tabs: true }));
      alive();
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      alive();
      let m: { t?: unknown; tabs?: unknown; rev?: unknown };
      try {
        m = JSON.parse(String(ev.data)) as typeof m;
      } catch {
        return;
      }
      const rev = m.t === "hello" ? m.tabs : m.t === "tabs" ? m.rev : undefined;
      if (m.t === "hello") this.wait = 2000;
      if (typeof rev === "number") this.heard(rev);
    };
    ws.onerror = () => undefined;
    ws.onclose = (ev) => gone(ev.code);
  }

  private later(ms: number): void {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.connect(), ms);
  }
}
