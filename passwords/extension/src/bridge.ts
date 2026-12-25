// The page that stands between the extension and the desktop app (toapp.ts). It's never seen, and
// holds nothing: a question from the extension goes to the app, and the app's answer back. The app
// puts `toPromptly` here and calls `fromPromptly`, both from outside the page.
//
// It also does the talking for tabs between the person's devices (core/tablink.ts): it seals, opens
// and fetches, and hears when there is something new. What it's about is the app's business.
import { ApiError, OfflineError } from "../../../frontend/src/passwords/core/api";
import { fromB64u } from "../../../frontend/src/passwords/core/bytes";
import { aesKey } from "../../../frontend/src/passwords/core/primitives";
import { IdbStore } from "../../../frontend/src/passwords/core/store";
import { TabChannel, type TabKey, TabLink } from "../../../frontend/src/passwords/core/tablink";
import { ext } from "./rpc";
import { mayAsk } from "./toapp";

type Said = { here?: true; pp?: number; r?: unknown; tell?: unknown };
type TabsOp = { do: string; key?: string; scope?: string; args?: unknown[] };
const page = window as unknown as { toPromptly?: (text: string) => void; fromPromptly: (m: Said) => void; promptlyTabs: (m: TabsOp) => Promise<unknown> };

const waiting = new Map<number, (r: unknown) => void>();
/** Asked before the app was listening. */
let early: string[] = [];
let last = 0;

ext.runtime.onMessage.addListener((m: { t?: unknown }, sender, reply) => {
  if (typeof m?.t !== "string" || !m.t.startsWith("app:") || !mayAsk(sender)) return false;
  waiting.set(++last, reply);
  const text = JSON.stringify({ pp: last, m });
  if (page.toPromptly) page.toPromptly(text);
  else early.push(text);
  return true;
});

page.fromPromptly = (d) => {
  if (d.here) {
    for (const text of early) page.toPromptly?.(text);
    early = [];
    void ext.runtime.sendMessage({ t: "appReady" }).catch(() => undefined);
  } else if (typeof d.pp === "number") {
    waiting.get(d.pp)?.(d.r);
    waiting.delete(d.pp);
  } else if (d.tell) void ext.runtime.sendMessage(d.tell).catch(() => undefined);
};

// ---- Tabs between the person's devices ----------------------------------------------------

const store = new IdbStore("promptly-vault");
const meta = (k: string) => store.getMeta<string>(k);

async function where() {
  const [server, token] = await Promise.all([meta("server_url"), meta("device_token")]);
  return server && token ? { server, token } : null;
}

const news = (m: object) => page.toPromptly?.(JSON.stringify({ m: { t: "app:tabs", ...m } }));
const channel = new TabChannel(where, (rev) => news({ rev }), () => news({ refused: true }));
let had: { key: string; made: TabKey } | null = null;

/** Asked by the app, from outside the page. The key comes along each time: nothing is kept here. */
page.promptlyTabs = async ({ do: what, key, scope, args = [] }) => {
  try {
    if (what === "listen") return { ok: true, r: channel.start() };
    if (what === "quiet") return { ok: true, r: channel.stop() };
    if (what === "who") return { ok: true, r: { device: (await meta("device_id")) ?? null, connected: !!(await where()) } };
    if (key && scope && had?.key !== key + scope) had = { key: key + scope, made: { key: await aesKey(fromB64u(key)), scope } };
    const link = new TabLink(where, key ? had!.made : null);
    const can: Record<string, (...a: never[]) => Promise<unknown>> = {
      look: (since: number) => link.look(since),
      me: link.me,
      rename: link.rename,
      send: (id: string, target: string, p: never) => link.send(id, target, p),
      received: link.received,
      others: () => link.others(),
      putOpen: (device: string, p: never) => link.putOpen(device, p),
      putShared: (part: string, base: number, doc: never) => link.putShared(part, base, doc),
      forgetMine: link.forgetMine,
    };
    return { ok: true, r: (await can[what](...(args as never[]))) ?? null };
  } catch (e) {
    if (e instanceof OfflineError) return { ok: false, offline: true, error: "Your server can't be reached." };
    if (e instanceof ApiError) return { ok: false, status: e.status, error: typeof e.detail === "string" ? e.detail : e.message };
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};
