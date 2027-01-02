// The Passwords extension in the desktop app on a Mac, where the browser is WebKit. It has no
// bookmarks, history, idle or offscreen API. The app keeps the bookmarks and the history itself
// there, and answers for them (`app/shell/src-tauri/src/web/mac/extras.rs`): asked by native
// messaging, which no page of a site can reach. What changes comes by the app's page (bridge.ts).

type Heard = (...args: unknown[]) => void;

function event() {
  const all = new Set<Heard>();
  return {
    addListener: (f: Heard) => void all.add(f),
    removeListener: (f: Heard) => void all.delete(f),
    hasListener: (f: Heard) => all.has(f),
    say: (args: unknown[]) => all.forEach((f) => f(...args)),
  };
}

async function ask(base: typeof chrome, what: string, args: unknown[]): Promise<unknown> {
  const said = (await base.runtime.sendNativeMessage("org.promptly.app", JSON.stringify({ do: what, args }) as unknown as object)) as unknown;
  const r = JSON.parse(String(said)) as { ok: boolean; r?: unknown; error?: string };
  if (!r.ok) throw new Error(r.error ?? "The app didn't answer");
  return r.r ?? undefined;
}

/** The browser's own API, with what it lacks beside it. */
export function withMac(base: typeof chrome): typeof chrome {
  const does = (of: string, names: string[]) => Object.fromEntries(names.map((n) => [n, (...args: unknown[]) => ask(base, `${of}.${n}`, args)]));
  const events = (names: string[]) => Object.fromEntries(names.map((n) => [n, event()]));
  const bookmarks = {
    ...does("bookmarks", ["getTree", "get", "getChildren", "search", "create", "update", "move", "remove", "removeTree"]),
    ...events(["onCreated", "onRemoved", "onChanged", "onMoved", "onChildrenReordered", "onImportEnded"]),
  };
  const history = { ...does("history", ["search"]), ...events(["onVisited", "onVisitRemoved"]) };
  const mine: Record<string, unknown> = {
    bookmarks,
    history,
    // The app says by itself when the computer is locked (toapp.ts).
    idle: events(["onStateChanged"]),
    clipboardByApp: {
      write: (text: string) => ask(base, "clipboard.write", [text]) as Promise<boolean>,
      read: () => ask(base, "clipboard.read", []) as Promise<string | null>,
    },
    // Asked for and given with the rest as it was loaded; WebKit doesn't know these two by name.
    permissions: Object.assign(Object.create(base.permissions ?? null), {
      contains: async (p: chrome.permissions.Permissions) => {
        const permissions = (p.permissions ?? []).filter((n) => !["bookmarks", "history", "clipboardRead"].includes(n));
        return (!permissions.length && !p.origins?.length) || base.permissions.contains({ ...p, permissions });
      },
      request: async () => true,
      remove: async () => false,
      onAdded: base.permissions?.onAdded,
      onRemoved: base.permissions?.onRemoved,
    }),
    // Its own object, so that a page of ours can put another `create` in it (rpc.ts).
    tabs: parts(base, "tabs"),
  };
  base.runtime.onMessage.addListener((m: { t?: unknown; of?: string; what?: string; args?: unknown[] }, sender) => {
    if (m?.t !== "macNews" || sender.id !== base.runtime.id || !sender.url?.startsWith(base.runtime.getURL("bridge.html"))) return false;
    const of = m.of === "bookmarks" ? bookmarks : m.of === "history" ? history : null;
    (of as Record<string, { say?: (a: unknown[]) => void }> | null)?.[m.what ?? ""]?.say?.(m.args ?? []);
    return false;
  });
  return new Proxy(base, { get: (of, name) => (typeof name === "string" && name in mine ? mine[name] : Reflect.get(of, name, of)) });
}

/** One part of the API, whose functions still find the real one. */
function parts(base: typeof chrome, name: "tabs"): unknown {
  const real = base[name] as unknown as Record<string, unknown> | undefined;
  const put: Record<PropertyKey, unknown> = {};
  return new Proxy(
    {},
    {
      get: (_, k) => {
        if (k in put) return put[k];
        const v = real?.[k as string];
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(real) : v;
      },
      set: (_, k, v) => ((put[k] = v), true),
      has: (_, k) => k in put || (!!real && k in real),
    },
  );
}
