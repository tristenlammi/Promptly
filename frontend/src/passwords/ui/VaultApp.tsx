// What state the vault is in: being made, joined, locked or open. The open vault is in Main.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ConfirmHost } from "../../components/shared/ConfirmDialog";
import { backToJoining } from "../../join/comeBack";
import { ApiError, OfflineError } from "../core/api";
import { openPasskeyUnlock, type PasskeyUnlock } from "../core/connections";
import { MemoryStore } from "../core/store";
import { strengthOf } from "../core/strength";
import { VaultClient } from "../core/vault";
import { useAnswers } from "./answers";
import { ConnectScreen } from "./Connect";
import { Button, Spinner } from "./kit";
import { OpenVault, type Start } from "./OpenVault";
import { Onboarding } from "./Onboarding";
import type { Platform } from "./platform";
import { QrCameraHost } from "./qr";
import { JoinDevice, LockScreen, LockTile, Unlock } from "./Unlock";

type Phase = "boot" | "signin" | "unavailable" | "onboarding" | "join" | "locked" | "open";

/** "Good": what a vault password has to be before the server may keep a locked Secret Key. */
const JOIN_STRENGTH = 3;

export function deviceLabel(kind: Platform["kind"]): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  if (kind === "windows") return "Windows app";
  return os ? `${browser} on ${os}` : browser;
}

export function VaultApp({ platform, onOpen }: { platform: Platform; onOpen?: () => void }) {
  const vault = useMemo(() => {
    const v = new VaultClient(platform.api, platform.store, platform.kind);
    v.onRekey = platform.rekeyed;
    // Its strength is all that guards the copy if a whole server is stolen, so not a fair one.
    v.strongEnough = async (password) => (await strengthOf(password)).score >= JOIN_STRENGTH;
    return v;
  }, [platform]);
  const answers = useAnswers(platform);
  const [phase, setPhase] = useState<Phase>("boot");
  const [opening, setOpening] = useState(false);
  const [username, setUsername] = useState("");
  const [preview, setPreview] = useState(true);
  const [notice, setNotice] = useState("");
  const [trying, setTrying] = useState(false);
  /** Just typed, until the first sync has said whether the server may have its copy. */
  const typed = useRef("");
  const start = useRef<Start>({});
  const [passkeyUnlock, setPasskeyUnlock] = useState<PasskeyUnlock | null>(null);
  // Only offered once it's been turned on here, and the host can still do it.
  const [helloOn, setHelloOn] = useState(false);
  useEffect(() => {
    if (phase !== "locked" || !platform.hello) return;
    void (async () => {
      const enabled = await platform.store.getMeta<boolean>("hello_enabled");
      setHelloOn(!!enabled && (await platform.hello!.available().catch(() => false)));
    })();
  }, [phase, platform]);
  useEffect(() => {
    if (phase === "locked" && platform.kind === "web") void platform.store.getMeta<PasskeyUnlock>("passkey_unlock").then((v) => setPasskeyUnlock(v ?? null));
  }, [phase, platform]);

  const connectCode = useMemo(() => (location.pathname.startsWith("/passwords/connect") ? new URLSearchParams(location.search).get("code") : null), []);

  const boot = useCallback(async () => {
    setTrying(true);
    try {
      const pre = await platform.api.prelogin();
      setPreview(pre.preview);
      setNotice("");
      if (!pre.enabled) return setPhase("unavailable");
      if (connectCode) return setPhase("locked");
      if (!pre.exists) {
        try {
          const r = await fetch("/api/auth/me", { credentials: "same-origin", headers: { Authorization: `Bearer ${await platform.api.auth()}` } });
          if (r.ok) setUsername(((await r.json()) as { username?: string }).username ?? "");
        } catch {
          /* only used for the sheet's label */
        }
        return setPhase("onboarding");
      }
      if (!(await vault.hasDeviceKit())) return setPhase("join");
      const open = await platform.restore?.();
      if (open) {
        await vault.restoreSession(open.secret, open.session);
        return setPhase("open");
      }
      setPhase("locked");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        if (platform.signIn) platform.signIn();
        setPhase("signin");
      } else if (e instanceof ApiError && e.status === 403) {
        setPhase("unavailable");
      } else if (e instanceof OfflineError || (e instanceof ApiError && e.status >= 500)) {
        // The server's down. If this device has a copy, it still opens.
        const cached = await platform.store.getAccount();
        if (cached && (await vault.hasDeviceKit())) {
          setNotice("Your server can't be reached. Your vault still opens, from this device's copy.");
          setPhase("locked");
        } else {
          setNotice("Your server can't be reached, and this device has no copy of your vault yet.");
          setPhase("unavailable");
        }
      } else {
        setNotice(e instanceof Error ? e.message : "Something went wrong");
        setPhase("unavailable");
      }
    } finally {
      setTrying(false);
    }
  }, [platform, vault, connectCode]);

  useEffect(() => {
    void boot();
  }, [boot]);
  const opened = useRef(onOpen);
  opened.current = onOpen;
  useEffect(() => {
    if (phase === "open") opened.current?.();
  }, [phase]);

  const unlocked = (password?: string, first?: Start) => {
    typed.current = password ?? "";
    start.current = first ?? {};
    setNotice("");
    setPhase("open");
    // The lock opens over the vault, which can be used underneath already.
    setOpening(true);
    setTimeout(() => setOpening(false), 460);
  };

  const screen = () => {
    if (connectCode && phase !== "boot" && phase !== "signin") return <ConnectScreen api={platform.api} code={connectCode} />;
    switch (phase) {
      case "boot":
      case "signin":
        return <main className="pw-lock"><Spinner label="Loading…" /></main>;
      case "unavailable":
        return (
          <LockScreen title={notice ? "Not reachable" : "Turned off here"} note={notice || "Passwords is turned off on this server."}>
            {notice && <Button kind="primary" busy={trying} onClick={() => void boot()}>Try again</Button>}
          </LockScreen>
        );
      case "onboarding":
        return (
          <Onboarding
            vault={vault}
            username={username || "you"}
            preview={preview}
            serverUrl={platform.baseUrl}
            onDone={(password, first) => {
              const back = backToJoining();
              if (back) return location.assign(back);
              unlocked(password, { route: first === "transfer" ? "transfer" : undefined, promptly: first === "promptly" ? username : undefined });
            }}
          />
        );
      case "join":
        return <JoinDevice vault={vault} deviceName={deviceLabel(platform.kind)} kind={platform.kind} baseUrl={platform.baseUrl} onReady={(password) => unlocked(password)} />;
      case "locked":
        return (
          <Unlock
            vault={vault}
            deviceName={deviceLabel(platform.kind)}
            kind={platform.kind}
            baseUrl={platform.baseUrl}
            notice={notice}
            onRetry={() => void boot()}
            delegate={
              platform.unlock
                ? async (password) => {
                    await platform.unlock!(password);
                    const open = await platform.restore?.();
                    if (open) await vault.restoreSession(open.secret, open.session);
                  }
                : undefined
            }
            onOpen={unlocked}
            pin={
              platform.pin?.has()
                ? async (p) => {
                    const secret = await platform.pin!.open(p);
                    await platform.adoptSecret?.(secret);
                    await vault.unlockWithSecret(secret);
                    secret.fill(0);
                  }
                : undefined
            }
            passkey={
              passkeyUnlock
                ? async () => {
                    const secret = await openPasskeyUnlock(passkeyUnlock);
                    await vault.unlockWithSecret(secret);
                    secret.fill(0);
                  }
                : undefined
            }
            helloName={platform.hello?.name}
            hello={
              platform.hello && helloOn
                ? async () => {
                    const secret = await platform.hello!.unlock();
                    if (!secret) throw new Error(`${platform.hello!.name ?? "Windows Hello"} didn't confirm it's you`);
                    await vault.unlockWithSecret(secret);
                  }
                : undefined
            }
          />
        );
      case "open":
        return <OpenVault platform={platform} vault={vault} preview={preview} typed={typed} start={start} answers={answers} onLock={() => setPhase("locked")} />;
    }
  };
  return (
    <>
      {screen()}
      {opening && <div className="pw-lock pw-opening" data-open="" aria-hidden><div className="pw-lockbox"><LockTile /></div></div>}
      {phase !== "open" && answers.bar(false)}
      <QrCameraHost />
      <ConfirmHost />
    </>
  );
}

export { MemoryStore };
