// The full vault inside the extension (tab and side panel), and the first-run connect
// flow: enter a server, grant that one host, approve in a signed-in tab, then open it with the
// vault password as any new device does.
import "./theme";

import { LockSetting } from "./lockchoice";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

import { ToggleRow } from "../../../frontend/src/components/shared/Toggle";
import { VaultApi } from "../../../frontend/src/passwords/core/api";
import { b64u, fromB64u } from "../../../frontend/src/passwords/core/bytes";
import { IdbStore } from "../../../frontend/src/passwords/core/store";
import { strongEnough } from "../../../frontend/src/passwords/core/strength";
import { VaultClient } from "../../../frontend/src/passwords/core/vault";
import { Button, Callout, errorText, inputClass, Label, Spinner } from "../../../frontend/src/passwords/ui/kit";
import type { Platform } from "../../../frontend/src/passwords/ui/platform";
import { Onboarding } from "../../../frontend/src/passwords/ui/Onboarding";
import { EndRow } from "../../../frontend/src/passwords/ui/Page";
import { JoinDevice, LockScreen } from "../../../frontend/src/passwords/ui/Unlock";
import { VaultApp } from "../../../frontend/src/passwords/ui/VaultApp";
import { HelloOffer } from "./helloui";
import { nativeHello } from "./native";
import { toApp } from "./toapp";
import { BrowserSyncSettings } from "./syncsettings";
import { HELLO, APP_BUILD, ext, type StateOut } from "./rpc";

declare const __ENGINE__: string;
declare const __TEST_BUILD__: boolean;

const engine = __ENGINE__ === "firefox" ? "firefox" : "chromium";

async function call<T>(m: unknown): Promise<T> {
  const r = (await ext.runtime.sendMessage(m)) as { ok: boolean; r?: T; error?: string };
  if (!r?.ok) throw new Error(r?.error ?? "No answer from the extension");
  return r.r as T;
}

const store = new IdbStore("promptly-vault");
let changedTimer: ReturnType<typeof setTimeout> | null = null;
let lockingHere = false;

/** What this computer is called, as the desktop app says. */
let computer = "";

function deviceName(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Vivaldi/.test(ua) ? "Vivaldi" : /OPR\//.test(ua) ? "Opera" : "Chrome";
  if (APP_BUILD) return computer || `Promptly browser on ${/Mac OS/.test(ua) ? "Mac" : "Windows"}`;
  const os = /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  return `${browser} extension${os ? ` on ${os}` : ""}`;
}

function normaliseServer(input: string): string | null {
  try {
    const u = new URL(input.includes("://") ? input : `https://${input}`);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && /^(localhost|127\.0\.0\.1|.*\.localhost)$/.test(u.hostname))) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** One thing at a time, before there's a vault to show. */
function Step({ title, children, testId }: { title: string; children?: ReactNode; testId?: string }) {
  return (
    <div data-testid={testId}>
      <LockScreen title={title}>
        <div className="grid gap-3">{children}</div>
      </LockScreen>
    </div>
  );
}

const Waiting = ({ label }: { label: string }) => <main className="pw-lock"><Spinner label={label} /></main>;

function Connect({ onDone }: { onDone: () => void }) {
  // Only ever a suggestion, from the page in front when Set up was clicked. It's on screen to check.
  const suggested = new URLSearchParams(location.search).get("server") ?? "";
  const [server, setServer] = useState(suggested);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(false);
  // In the desktop app it's the Promptly that's already open beside this.
  const [known, setKnown] = useState<string | null | undefined>(APP_BUILD ? undefined : null);
  useEffect(() => {
    if (!APP_BUILD) return;
    toApp<{ server: string | null; computer?: string }>({ t: "app:server" }).then(
      (r) => {
        computer = r.computer ?? "";
        if (r.server) setServer(r.server);
        setKnown(r.server);
      },
      () => setKnown(null),
    );
  }, []);

  // Nothing to ask in the app: the person is signed in to Promptly beside this, and it's told so.
  const [alone, setAlone] = useState(APP_BUILD);
  const connect = async (origin: string) => {
    setError("");
    setAlone(true);
    try {
      const api = new VaultApi(origin, () => null);
      const started = await api.connectStart(deviceName(), engine, ["vault", "mail_codes"]);
      await toApp({ t: "app:approve", code: started.code });
      const r = await api.connectPoll(started.id, started.poll_secret);
      if (r.status !== "approved" || !r.token) throw new Error("Your server didn't let this browser in.");
      await call({ t: "connected", serverUrl: origin, token: r.token, deviceId: r.device_id, userId: r.user_id });
      onDone();
    } catch (err) {
      setAlone(false);
      setError(errorText(err));
    }
  };
  useEffect(() => {
    if (known) void connect(known);
    // Once, when the app has said which server.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [known]);

  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const origin = normaliseServer(server);
    if (!origin) return setError("That doesn't look like a server address. It needs https, except on your own machine.");
    // Must happen inside the click: browsers refuse it otherwise.
    const granted = APP_BUILD || (await ext.permissions.request({ origins: [`${origin}/*`] }));
    if (!granted) return setError("The browser needs permission to talk to that server.");
    try {
      const api = new VaultApi(origin, () => null);
      const started = await api.connectStart(deviceName(), engine, ["vault", "mail_codes"]);
      setCode(started.code);
      setWaiting(true);
      const approve = `${origin}/passwords/connect?code=${started.code}`;
      const tab = APP_BUILD ? await toApp<number>({ t: "app:open", url: approve }) : void (await ext.tabs.create({ url: approve }));
      // Back to this screen when it's settled: the approval had the page to itself.
      const back = () => (APP_BUILD ? toApp({ t: "app:panel", what: "vault", keep: true, ...(tab ? { close: tab } : {}) }).catch(() => undefined) : undefined);
      const until = Date.now() + 9 * 60 * 1000;
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, 1500));
        const r = await api.connectPoll(started.id, started.poll_secret);
        if (r.status === "approved" && r.token) {
          await call({ t: "connected", serverUrl: origin, token: r.token, deviceId: r.device_id, userId: r.user_id });
          await back();
          return onDone();
        }
        if (r.status === "denied") {
          await back();
          setWaiting(false);
          return setError("That was refused on the server.");
        }
      }
      setWaiting(false);
      setError("That timed out. Try again.");
    } catch (err) {
      setWaiting(false);
      setError(errorText(err));
    }
  };

  if (known === undefined) return null;
  if (known && alone) return <Waiting label="Opening your vault…" />;
  if (known && !waiting) {
    return (
      <Step title="Your vault couldn't be reached">
        <p className="text-[var(--text-muted)]">It's on <span className="font-medium text-[var(--text)]">{new URL(known).host}</span>.</p>
        <form onSubmit={start} className="grid gap-3">
          {error && <Callout kind="danger">{error}</Callout>}
          <Button kind="primary" onClick={() => void connect(known)}>Try again</Button>
          <Button type="submit">Say yes in a tab instead</Button>
        </form>
      </Step>
    );
  }
  if (waiting) {
    return (
      <Step title="Say yes in the other tab">
        <p>Promptly opened in a tab. Sign in if it asks. If it shows <code data-testid="connect-code" className="font-mono font-semibold">{code}</code>, say yes there.</p>
        <Spinner label="Waiting for you…" />
      </Step>
    );
  }
  return (
    <Step title="Where is your Promptly?">
      <form onSubmit={start} className="grid gap-3">
        <Label text="Your server's address" hint="The address you use for Promptly, for example https://home.example.org">
          <input className={inputClass} autoFocus value={server} onChange={(e) => setServer(e.target.value)} />
        </Label>
        {suggested && <p className="ui-small">This came from the page you were on. Make sure it's your own Promptly: your encrypted vault is kept there.</p>}
        {error && <Callout kind="danger">{error}</Callout>}
        <Button kind="primary" type="submit">Connect</Button>
        <p className="ui-small">The browser asks if this may talk to that one server. Then you say yes in a Promptly tab.</p>
      </form>
    </Step>
  );
}

function Access({ onDone }: { onDone: () => void }) {
  const [state, setState] = useState<"ask" | "busy">("ask");
  const all = async () => {
    setState("busy");
    const granted = await ext.permissions.request({ origins: ["https://*/*", "http://*/*"] });
    await call({ t: "setAccess", onClickOnly: !granted });
    onDone();
  };
  const onClick = async () => {
    await call({ t: "setAccess", onClickOnly: true });
    onDone();
  };
  // In the desktop app this is the browser's own password manager: there is nothing to ask.
  useEffect(() => {
    if (APP_BUILD) void call({ t: "setAccess", onClickOnly: false }).then(onDone);
    // Once, when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (APP_BUILD) return null;
  return (
    <Step title="Where may it fill in passwords?">
      <p>To see where a password goes, it has to look at the page. It looks only at the boxes, sends nothing anywhere, and your server never learns which sites you visit.</p>
      <Button kind="primary" disabled={state === "busy"} onClick={all}>On every site</Button>
      <Button disabled={state === "busy"} onClick={onClick}>Only when I click its button</Button>
      <p className="ui-small">"Only when I click" is the safest, because a page can't trick you into a click you don't see. It takes one more click. You can change it in Settings.</p>
    </Step>
  );
}

/** Bookmarks in this browser, kept the same as every other browser this vault is connected in. */
function BookmarkSettings() {
  type Shown = { on: boolean; granted: boolean; at?: string; total?: number; unsynced?: number; failed?: number; away?: boolean; held?: { fromBrowser: number; fromVault: number }; error?: string; inBrowser?: number };
  const [s, setS] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const load = () => call<Shown>({ t: "bookmarkState" }).then(setS);
  useEffect(() => {
    void load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  if (!s) return null;
  const toggle = async (on: boolean) => {
    // Has to be asked for while the click still counts, so before anything else happens.
    const asked = on ? ext.permissions.request({ permissions: ["bookmarks"] }) : Promise.resolve(true);
    const granted = await asked.catch(() => false);
    setProblem("");
    if (!granted) return setProblem("The browser didn't give permission to reach your bookmarks, so sync stays off.");
    setBusy(true);
    try {
      const r = await call<{ ok: boolean; error?: string }>({ t: "setBookmarks", on });
      if (!r.ok) setProblem(r.error ?? "Couldn't change that.");
      if (!on) await ext.permissions.remove({ permissions: ["bookmarks"] }).catch(() => false);
      await load();
    } finally {
      setBusy(false);
    }
  };
  const answer = async (go: boolean) => {
    setBusy(true);
    try {
      await call({ t: "bookmarkAnswer", go });
      await load();
    } finally {
      setBusy(false);
    }
  };
  const saveCopy = async () => {
    const html = await call<string | null>({ t: "bookmarkExport" });
    if (!html) return;
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "bookmarks.html";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  return (
    <div data-testid="bookmark-settings" className="flex flex-col gap-2">
      <div className="ui-list">
        <ToggleRow title="Keep my bookmarks the same everywhere" detail="Locked in your vault, so your server can't read them" checked={s.on} disabled={busy} onChange={(on) => void toggle(on)} />
      </div>
      <p className="ui-small px-1">Turn it on in each browser you use. They keep up about once a minute while the vault is open. The first time only adds: nothing here is removed, apart from bookmarks you deleted in another browser, and exact doubles in a folder become one. If the browser has its own way to keep bookmarks the same, turn that off.</p>
      {problem && <Callout kind="danger">{problem}</Callout>}
      {s.on && !s.held && (
        <p role="status" data-testid="bookmark-status" className="ui-small px-1">
          {s.at ? `${s.total ?? 0} bookmarks and folders, last synced ${new Date(s.at).toLocaleTimeString()}.` : "Waiting for the first sync."}
          {s.inBrowser !== undefined ? ` This browser has ${s.inBrowser}.` : ""}
          {s.unsynced ? ` ${s.unsynced} stay in this browser only, because they aren't web addresses.` : ""}
          {s.failed ? ` ${s.failed} couldn't be changed in this browser, and will be tried again.` : ""}
          {s.error ? ` Last problem: ${s.error}` : ""}
          {s.away ? " Your server couldn't be reached, so your other browsers don't have the latest yet. It'll keep trying." : ""}
        </p>
      )}
      {s.on && s.held && (
        <Callout kind="warn">
          <div data-testid="bookmark-held" className="flex flex-col gap-2">
            <p>
              Bookmark sync has stopped to check with you. It would delete {s.held.fromBrowser ? `${s.held.fromBrowser} from your vault and every other browser, because they're gone from this one` : ""}
              {s.held.fromBrowser && s.held.fromVault ? ", and " : ""}
              {s.held.fromVault ? `${s.held.fromVault} from this browser, because they're gone from your vault` : ""}. If you didn't mean to delete that many, keep them.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button small kind="primary" disabled={busy} onClick={() => void answer(false)}>Keep them everywhere</Button>
              <Button small disabled={busy} onClick={() => void answer(true)}>Yes, delete them</Button>
            </div>
          </div>
        </Callout>
      )}
      {s.granted && <Button small onClick={() => void saveCopy()}>Save a copy of this browser's bookmarks</Button>}
    </div>
  );
}

/** What only the extension has. Mail codes are opt-in even though the device may read them. */
type ExtShown = { onClickOnly: boolean; fillOnOpen: boolean; fillOnOpenHome: boolean; mailCodes: boolean; pin: boolean; pinShort?: boolean; clipCheck: boolean };

function useExtSettings() {
  const [s, setS] = useState<ExtShown | null>(null);
  const load = () => call<ExtShown>({ t: "extSettings" }).then(setS);
  useEffect(() => {
    void load();
  }, []);
  return { s, load };
}

function ExtFilling() {
  const { s, load } = useExtSettings();
  const [error, setError] = useState("");
  if (!s) return null;
  const setOnOpen = async (on: boolean, home: boolean) => {
    await call({ t: "setFillOnOpen", on, home });
    await load();
  };
  const clickOnly = (on: boolean) => {
    setError("");
    // Turning this off needs every site, and the browser only asks inside the click.
    const asked = on ? Promise.resolve(true) : ext.permissions.request({ origins: ["https://*/*", "http://*/*"] });
    void asked.then(async (granted) => {
      if (granted) await call({ t: "setAccess", onClickOnly: on });
      else setError("The browser didn't let it look at every site, so it still waits for your click.");
      await load();
    });
  };
  return (
    <div className="grid gap-3">
      <div className="ui-list">
        <ToggleRow
          title="Fill sign-in pages when they open"
          detail={s.onClickOnly ? "Not while it waits for a click on its button" : "Only on the exact site it was saved for. You still press Sign in yourself"}
          checked={s.fillOnOpen}
          disabled={s.onClickOnly}
          onChange={(on) => void setOnOpen(on, s.fillOnOpenHome)}
        />
        {s.fillOnOpen && !s.onClickOnly && (
          <ToggleRow title="Also on my home network, on pages without https" detail="For addresses like 192.168.1.10. On somebody else's network, a computer with the same address could get that password" checked={s.fillOnOpenHome} onChange={(on) => void setOnOpen(true, on)} />
        )}
        <ToggleRow
          title="Offer codes and sign-in links from Promptly Mail"
          detail="Which ones belong to the page is worked out here. The page's address isn't sent"
          checked={s.mailCodes}
          onChange={(on) => void call({ t: "setMailCodes", on }).then(load)}
        />
        <ToggleRow title="Only fill when I click its button" detail="Sites that ask for a passkey then get the browser's own, not the ones in your vault" checked={s.onClickOnly} onChange={clickOnly} />
      </div>
      {s.fillOnOpen && !s.onClickOnly && <p className="ui-small px-1">With several logins for a site it's the one you used last there, and the small icon in the box has the others. A login that asks for your vault password again always waits for you.</p>}
      {error && <Callout kind="danger">{error}</Callout>}
    </div>
  );
}

function ExtClipboard() {
  const { s, load } = useExtSettings();
  if (!s) return null;
  return (
    <div className="ui-list">
      <ToggleRow
        title="Leave it when I've copied something else since"
        detail="For this the browser has to let it read what you copied"
        checked={s.clipCheck}
        onChange={(on) => {
          const asked = on ? ext.permissions.request({ permissions: ["clipboardRead"] }) : ext.permissions.remove({ permissions: ["clipboardRead"] });
          void asked.catch(() => false).then(load);
        }}
      />
    </div>
  );
}

function ExtPin() {
  const { s, load } = useExtSettings();
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  if (!s) return null;
  return (
    <div className="grid gap-2">
      {s.pin && s.pinShort && <Callout kind="warn">This PIN has fewer than 6 digits, which is easy to guess. Remove it and choose one of 6 or more.</Callout>}
      <div className="ui-list">
        {s.pin ? (
          <EndRow title="A PIN for this browser" detail="It's on">
            <Button
              small
              onClick={async () => {
                await call({ t: "setPin", pin: null });
                await load();
              }}
            >
              Remove my PIN
            </Button>
          </EndRow>
        ) : (
          <div className="grid gap-3 p-4">
            <Label text="A PIN for this browser, 6 to 12 digits" hint="Works until the browser closes, or 8 hours after the vault locks. Five wrong tries here remove it. Someone who can open the browser's developer tools while your vault is open can copy it and guess without that limit, so it's weaker than your vault password.">
              <input className={inputClass} inputMode="numeric" type="password" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} />
            </Label>
            <Button
              className="justify-self-start"
              disabled={!pin}
              onClick={async () => {
                setError("");
                try {
                  await call({ t: "setPin", pin });
                  setPin("");
                  await load();
                } catch (err) {
                  setError(errorText(err));
                }
              }}
            >
              Set PIN
            </Button>
          </div>
        )}
      </div>
      {error && <Callout kind="danger">{error}</Callout>}
    </div>
  );
}

function Root() {
  const [state, setState] = useState<StateOut | null>(null);
  const [opened, setOpened] = useState(0);
  const [step, setStep] = useState<"load" | "connect" | "other" | "noaccount" | "join" | "access" | "vault" | "removed">("load");
  const [connected, setConnected] = useState<{ server: string; token: string } | null>(null);

  const reload = async () => {
    const s = await call<StateOut>({ t: "state" });
    setState(s);
    if (!s.connected) return setStep("connect");
    const server = (await store.getMeta<string>("server_url"))!;
    if (APP_BUILD) {
      // The app may be with another server by now, or somebody else signed in to it.
      const now = await toApp<{ server: string | null; user?: string | null; computer?: string }>({ t: "app:server" }).catch(() => null);
      computer = now?.computer ?? "";
      const whose = await store.getMeta<string>("user_id");
      if ((now?.server && now.server !== server) || (now?.user && whose && now.user !== whose)) {
        // Only when it's open: a lock has this page start over.
        if (s.unlocked) await call({ t: "lock" }).catch(() => undefined);
        return setStep("other");
      }
    }
    const token = (await store.getMeta<string>("device_token"))!;
    setConnected({ server, token });
    const client = new VaultClient(new VaultApi(server, () => token), store, engine);
    if (!(await client.hasDeviceKit())) {
      try {
        const pre = await client.api.prelogin();
        return setStep(pre.exists ? "join" : "noaccount");
      } catch {
        return setStep("join");
      }
    }
    const seen = await store.getMeta<boolean>("access_asked");
    // Chromium's test build is granted site access up front, since nothing can click
    // its permission prompt. Firefox's can answer, so it walks the real path.
    if (!seen && !(__TEST_BUILD__ && engine === "chromium")) return setStep("access");
    setStep("vault");
  };

  useEffect(() => {
    reload();
  }, []);

  // Using this page counts as using the vault, so the background's auto-lock waits. It's
  // told at most every 20 seconds, which is plenty next to a timer in minutes.
  useEffect(() => {
    let last = 0;
    const active = () => {
      const now = Date.now();
      if (now - last < 20_000) return;
      last = now;
      call({ t: "activity" }).catch(() => undefined);
    };
    const events = ["mousemove", "keydown", "pointerdown", "scroll", "touchstart"];
    events.forEach((e) => window.addEventListener(e, active, { passive: true }));
    return () => events.forEach((e) => window.removeEventListener(e, active));
  }, []);

  // Locked from somewhere else: the popup, the timer, the machine going to sleep. This
  // page holds keys of its own, so it starts over and comes back locked.
  useEffect(() => {
    const listener = (m: { t?: string }) => {
      if (m?.t === "locked" && !lockingHere) location.reload();
    };
    ext.runtime.onMessage.addListener(listener);
    return () => ext.runtime.onMessage.removeListener(listener);
  }, []);

  const platform = useMemo<Platform | null>(() => {
    if (!connected) return null;
    const api = new VaultApi(connected.server, () => connected.token);
    const bridge = nativeHello();
    return {
      kind: engine,
      baseUrl: connected.server,
      api,
      store,
      lockControls: <LockSetting />,
      pinControls: <ExtPin />,
      fillControls: <ExtFilling />,
      clipboardControls: <ExtClipboard />,
      bookmarkControls: <BookmarkSettings />,
      browserSyncControls: <BrowserSyncSettings />,
      browser: APP_BUILD,
      // The server no longer knows this computer: it was taken off the person's devices.
      signIn: APP_BUILD ? () => setStep("removed") : undefined,
      // Through the desktop app's host, where it's installed and has registered this
      // extension. Otherwise it reports it's not available, and nothing's offered.
      hello: {
        name: HELLO,
        ...bridge,
        // Turned off by hand, it isn't offered again after the next unlock.
        disable: APP_BUILD ? () => call({ t: "helloSet", on: false }).then(() => call<void>({ t: "helloLater" })) : bridge.disable,
        unlock: async () => {
          // In the app the background asks, and this page takes its keys from there.
          if (APP_BUILD) {
            const { ok } = await call<{ ok: boolean }>({ t: "helloUnlock" });
            if (!ok) return null;
            const s = await call<{ unlock: string | null }>({ t: "session" });
            return s.unlock ? fromB64u(s.unlock) : null;
          }
          const secret = await bridge.unlock();
          if (secret) await call({ t: "unlockWithSecret", secret: b64u(secret) });
          return secret;
        },
      },
      // The background keeps time for sensitive copies, so they clear with this page closed.
      copy: async (text, sensitive) => {
        await navigator.clipboard.writeText(text);
        if (sensitive) await call({ t: "clipWatch", text });
      },
      clearClipboard: async () => {
        await call({ t: "clipClear" });
      },
      restore: async () => {
        const s = await call<{ unlock: string | null; session: string | null }>({ t: "session" });
        return s.unlock ? { secret: fromB64u(s.unlock), session: s.session } : null;
      },
      unlock: (password: string) => {
        lockingHere = false;
        return call({ t: "unlock", password });
      },
      lock: () => {
        lockingHere = true;
        // Only for this one. A lock from anywhere else later on still has to bring the page back.
        return call({ t: "lock" }).finally(() => {
          lockingHere = false;
        });
      },
      // The background holds its own secret, made from the old password. If it can't get a new
      // one, this browser asks for the password rather than carrying on with a stale one.
      rekeyed: (password) => call({ t: "unlock", password }).catch(() => call({ t: "lock" })),
      notifyChanged: () => {
        // Now, in case this page closes straight after a save, and once more when a
        // burst of changes has settled.
        call({ t: "sync" }).catch(() => undefined);
        if (changedTimer) clearTimeout(changedTimer);
        changedTimer = setTimeout(() => call({ t: "sync" }).catch(() => undefined), 500);
      },
      subscribeChanged: (cb) => {
        const listener = (m: { t?: string }) => {
          if (m?.t === "vaultChanged") cb();
        };
        ext.runtime.onMessage.addListener(listener);
        return () => ext.runtime.onMessage.removeListener(listener);
      },
    };
  }, [connected]);

  if (step === "load" || !state) return <Waiting label="Loading…" />;
  if (step === "connect") return <Connect onDone={reload} />;
  if (step === "other") {
    return (
      <Step title="This vault is another account's" testId="other-person">
        <p>This app has the vault of a different Promptly account than the one signed in now. To see that one, sign in to Promptly with it again.</p>
        <Button kind="primary" onClick={() => void call({ t: "forget" }).then(reload)}>Use the vault of the account signed in now</Button>
        <p className="ui-small">The other vault stays on its server. Only this computer's copy is removed, with anything saved here while offline.</p>
      </Step>
    );
  }
  if (step === "removed") {
    return (
      <Step title="This computer was removed" testId="removed">
        <p>It's no longer on your list of devices, so your server doesn't let it into your vault. If that was you, you can connect it again.</p>
        <Button kind="primary" onClick={() => void call({ t: "forget" }).then(reload)}>Connect again</Button>
        <p className="ui-small">Your vault stays on your server. Only this computer's copy is replaced, and anything saved here while offline is lost.</p>
      </Step>
    );
  }
  if (step === "noaccount" && connected && APP_BUILD) {
    const client = new VaultClient(new VaultApi(connected.server, () => connected.token), store, engine);
    client.strongEnough = strongEnough;
    return <Onboarding vault={client} username="you" preview={state.preview} serverUrl={connected.server} onDone={async (password) => {
      await client.lock();
      await call({ t: "unlock", password }).catch(() => undefined);
      await reload();
    }} />;
  }
  if (step === "noaccount" && connected) {
    return (
      <Step title="Set up your vault first">
        <p>You have no vault yet. Make one in Promptly, then come back here.</p>
        <Button kind="primary" onClick={() => ext.tabs.create({ url: `${connected.server}/passwords` })}>Open Promptly</Button>
        <Button onClick={reload}>I've done that</Button>
      </Step>
    );
  }
  if (step === "join" && connected) {
    const client = new VaultClient(new VaultApi(connected.server, () => connected.token), store, engine);
    client.strongEnough = strongEnough;
    return <JoinDevice vault={client} deviceName={deviceName()} kind={engine} baseUrl={connected.server} onReady={async (password) => {
      await client.lock();
      // They've just typed it: the background opens with it too, rather than asking again.
      await call({ t: "unlock", password }).catch(() => undefined);
      await reload();
    }} />;
  }
  if (step === "access") {
    return (
      <Access
        onDone={async () => {
          await store.setMeta("access_asked", true);
          reload();
        }}
      />
    );
  }
  if (!platform) return null;
  return (
    <>
      <VaultApp platform={platform} onOpen={() => setOpened((n) => n + 1)} />
      {APP_BUILD && opened > 0 && <HelloOffer key={opened} className="fixed bottom-4 right-4 z-40 w-80 shadow-[var(--shadow-lg)]" />}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Root />);
