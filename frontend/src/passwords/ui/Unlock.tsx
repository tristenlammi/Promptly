// Unlock, and getting the Secret Key onto a new device.
import { KeyRound, Lock } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";

import { ApiError } from "../core/api";
import { parseKitQr } from "../core/kit";
import { parseSecretKey } from "../core/keys";
import { type DeviceJoin, JoinRefusedError, type VaultClient, WrongPasswordError } from "../core/vault";
import { Button, Callout, errorText, inputClass, Label, Spinner } from "./kit";
import { QrImage, scanQrFromCamera } from "./qr";
import { ResetVault } from "./Screens";

export function Unlock({ vault, preview, onOpen, hello, delegate, passkey, pin, resetKind, resetUrl }: { resetKind?: string; resetUrl?: string; passkey?: () => Promise<void>; pin?: (pin: string) => Promise<void>; vault: VaultClient; preview: boolean; onOpen: (password?: string) => void; hello?: () => Promise<void>; delegate?: (password: string) => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const [pinText, setPinText] = useState("");

  useEffect(() => input.current?.focus(), []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      // Let the spinner paint: Argon2 blocks the page for a moment.
      await new Promise((r) => setTimeout(r, 30));
      if (delegate) await delegate(password);
      else await vault.unlock(password);
      setPassword("");
      onOpen(password);
    } catch (err) {
      if (err instanceof WrongPasswordError) setError("That master password isn't right.");
      else if (err instanceof ApiError && err.status === 429) setError(errorText(err));
      else setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-[var(--page-h,100dvh)] max-w-sm flex-col justify-center gap-4 p-4">
      <h1 className="flex items-center gap-2 text-xl font-semibold text-[var(--text)]">
        <Lock className="h-6 w-6 text-[var(--accent)]" /> Your vault is locked
      </h1>
      {preview && <span className="w-fit rounded bg-[color-mix(in_srgb,var(--warning)_20%,transparent)] px-2 py-0.5 text-xs font-medium text-[var(--text)]">Preview</span>}
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Label text="Master password">
          <input ref={input} className={inputClass} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Label>
        {error && <Callout kind="danger">{error}</Callout>}
        {busy ? <Spinner label="Unlocking…" /> : <Button kind="primary" type="submit" disabled={!password}>Unlock</Button>}
        {pin && (
          <div className="flex gap-2">
            <input className={inputClass} type="password" inputMode="numeric" aria-label="PIN" placeholder="PIN" autoComplete="off" value={pinText} onChange={(e) => setPinText(e.target.value)} />
            <Button
              disabled={!pinText}
              onClick={() => {
                setError("");
                pin(pinText)
                  .then(() => onOpen())
                  .catch((e) => {
                    setPinText("");
                    setError(errorText(e));
                  });
              }}
            >
              Use PIN
            </Button>
          </div>
        )}
        {passkey && <Button onClick={() => { setError(""); passkey().then(() => onOpen()).catch((e) => setError(errorText(e))); }}>Unlock with a passkey</Button>}
        {hello && <Button onClick={() => hello().then(() => onOpen()).catch((e) => setError(errorText(e)))}>Unlock with Windows Hello</Button>}
      </form>
      {resetKind && (
        <details className="text-sm text-[var(--text-muted)]">
          <summary className="cursor-pointer">I've lost my master password and my kit</summary>
          <div className="mt-2">
            <ResetVault vault={vault} kind={resetKind} baseUrl={resetUrl ?? ""} />
          </div>
        </details>
      )}
    </main>
  );
}

/** A device with no Secret Key yet: the vault password alone, where the server has its locked
 *  copy. Otherwise, or if that's locked, approve from another device or use the kit. */
export function JoinDevice({ vault, deviceName, onReady }: { vault: VaultClient; deviceName: string; onReady: (password: string) => void }) {
  const [mode, setMode] = useState<"asking" | "password" | "choose" | "approve" | "kit">("asking");
  /** The server has a copy, but too many wrong passwords were tried. */
  const [locked, setLocked] = useState(false);
  /** The server has none: say how to get one, and look for it now and then. */
  const [none, setNone] = useState(false);
  const [join, setJoin] = useState<DeviceJoin | null>(null);
  const [words, setWords] = useState<string[] | null>(null);
  const [status, setStatus] = useState("");
  const [secret, setSecret] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    vault.joinOffer().then(
      (o) => {
        if (!live) return;
        setLocked(o.locked);
        setNone(!o.offered);
        setMode(o.offered && !o.locked ? "password" : "choose");
      },
      () => live && setMode("choose"),
    );
    return () => {
      live = false;
    };
  }, [vault]);

  useEffect(() => {
    if (!none || mode !== "choose") return;
    let live = true;
    const t = setInterval(() => {
      vault.joinOffer().then(
        (o) => {
          if (!live || !o.offered) return;
          setNone(false);
          setLocked(o.locked);
          if (!o.locked) setMode("password");
        },
        () => undefined,
      );
    }, 5000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [vault, none, mode]);

  const submitPassword = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await new Promise((r) => setTimeout(r, 30));
      await vault.joinWithPassword(password);
      onReady(password);
    } catch (err) {
      if (err instanceof JoinRefusedError && err.locked) {
        setLocked(true);
        setMode("choose");
      } else if (err instanceof JoinRefusedError && err.left !== undefined && err.left <= 5) {
        setError(`${err.message} ${err.left === 1 ? "One more wrong one" : `${err.left} more wrong ones`} and adding devices is locked.`);
      } else setError(err instanceof ApiError && err.status === 429 ? waitText(err) : errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    setError("");
    try {
      setJoin(await vault.requestDevice(deviceName));
      setMode("approve");
    } catch (e) {
      setError(errorText(e));
    }
  };

  useEffect(() => {
    if (!join) return;
    let live = true;
    const tick = async () => {
      try {
        const s = await join.poll();
        if (!live) return;
        setWords(s.words);
        if (s.status === "approved") {
          setStatus("approved");
          return;
        }
        if (s.status === "denied") {
          setStatus("denied");
          return;
        }
        setTimeout(tick, 2000);
      } catch (e) {
        if (live) setError(errorText(e));
      }
    };
    tick();
    return () => {
      live = false;
    };
  }, [join]);

  const submitKit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const raw = await parseSecretKey(secret);
      await new Promise((r) => setTimeout(r, 30));
      await vault.unlock(password, raw);
      onReady(password);
    } catch (err) {
      setError(err instanceof WrongPasswordError ? "That master password or Secret Key isn't right." : errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const scan = async () => {
    try {
      const text = await scanQrFromCamera();
      const kit = text ? parseKitQr(text) : null;
      if (kit) setSecret(kit.secretKey);
      else if (text) setError("That QR isn't a recovery kit.");
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <main className="mx-auto flex min-h-[var(--page-h,100dvh)] max-w-md flex-col justify-center gap-4 p-4">
      <h1 className="flex items-center gap-2 text-xl font-semibold text-[var(--text)]">
        <KeyRound className="h-6 w-6 text-[var(--accent)]" /> {mode === "password" || mode === "asking" ? "Unlock your vault" : "Add this device"}
      </h1>
      {mode === "asking" && <Spinner label="Loading…" />}
      {mode === "password" && (
        <form data-testid="join-password" onSubmit={submitPassword} className="flex flex-col gap-3 text-sm text-[var(--text)]">
          <Label text="Vault password" hint="The master password you chose for Passwords, not the one you sign in to Promptly with.">
            <input className={inputClass} type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Label>
          {error && <Callout kind="danger">{error}</Callout>}
          {busy ? <Spinner label="Unlocking…" /> : <Button kind="primary" type="submit" disabled={!password}>Unlock</Button>}
          <button type="button" className="text-left text-xs text-[var(--accent-text)] underline" onClick={() => { setError(""); setMode("choose"); }}>Use another device or my recovery kit</button>
        </form>
      )}
      {mode === "choose" && (
        <div className="flex flex-col gap-3 text-sm text-[var(--text)]">
          {locked ? (
            <Callout kind="danger">
              <span data-testid="join-locked">Too many wrong passwords, so a new device can't be added with the password for now. Lift that in Passwords, Settings on a device you already use, or ask your admin. Your other devices still work.</span>
            </Callout>
          ) : (
            <p>This device doesn't have your Secret Key yet.</p>
          )}
          {none && (
            <Callout>
              <span data-testid="join-how">To need only your vault password here: on a device you already use, open Promptly in a web browser, then Passwords, Settings, New devices, and type it there. This screen then asks for it by itself.</span>
            </Callout>
          )}
          <Button kind="primary" onClick={start}>Approve from another device</Button>
          <Button onClick={() => setMode("kit")}>Use my recovery kit</Button>
        </div>
      )}
      {mode === "approve" && join && status === "" && (
        <div className="flex flex-col gap-3 text-sm text-[var(--text)]">
          <div className="self-center"><QrImage text={join.qrText} size={180} /></div>
          <p className="text-xs text-[var(--text-muted)]">On your other device, Devices then Scan a new device's QR opens this request directly. Or:</p>
          <p>Open Passwords on a device that's unlocked, go to Devices, and approve <strong>{deviceName}</strong>. Your code is <code className="font-mono">{join.code}</code>.</p>
          {words ? (
            <Callout>
              <div className="mb-1 font-medium">Check both devices show these words:</div>
              <div data-testid="safety-words" className="font-mono">{words.join(" ")}</div>
            </Callout>
          ) : (
            <Spinner label="Waiting for your other device…" />
          )}
        </div>
      )}
      {status === "approved" && (
        <form onSubmit={unlockOnSubmit(setError, setBusy, vault, password, onReady)} className="flex flex-col gap-3">
          <Callout>Approved. Now your master password.</Callout>
          <Label text="Master password">
            <input className={inputClass} type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Label>
          {error && <Callout kind="danger">{error}</Callout>}
          {busy ? <Spinner label="Unlocking…" /> : <Button kind="primary" type="submit">Unlock</Button>}
        </form>
      )}
      {status === "denied" && <Callout kind="danger">That request was refused from your other device.</Callout>}
      {mode === "kit" && (
        <form onSubmit={submitKit} className="flex flex-col gap-3">
          <Label text="Secret Key" hint="From your recovery kit. Starts with PWK1.">
            <input className={`${inputClass} font-mono`} autoFocus value={secret} autoComplete="off" spellCheck={false} onChange={(e) => setSecret(e.target.value)} />
          </Label>
          <Button onClick={scan}>Scan the QR on my kit</Button>
          <Label text="Master password">
            <input className={inputClass} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Label>
          {error && <Callout kind="danger">{error}</Callout>}
          {busy ? <Spinner label="Unlocking…" /> : <Button kind="primary" type="submit">Unlock</Button>}
          <button type="button" className="text-left text-xs text-[var(--accent-text)] underline" onClick={() => setMode("choose")}>Back</button>
        </form>
      )}
      {mode === "choose" && error && <Callout kind="danger">{error}</Callout>}
    </main>
  );
}

function waitText(e: ApiError): string {
  const minutes = Math.max(1, Math.ceil((e.retryAfter ?? 60) / 60));
  return `Too many wrong tries. Wait ${minutes === 1 ? "a minute" : `${minutes} minutes`}, then try again.`;
}

/** The submit handler for the master password after another device approved this one.
 *  A plain function, not a React hook (it used to be named like one). */
function unlockOnSubmit(setError: (s: string) => void, setBusy: (b: boolean) => void, vault: VaultClient, password: string, onReady: (password: string) => void) {
  return async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await new Promise((r) => setTimeout(r, 30));
      await vault.unlock(password);
      onReady(password);
    } catch (err) {
      setError(err instanceof WrongPasswordError ? "That master password isn't right." : errorText(err));
    } finally {
      setBusy(false);
    }
  };
}
