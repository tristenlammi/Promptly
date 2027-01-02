// The lock, and getting the vault onto a new device: its password is all it takes (D150).
import { LifeBuoy } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { ApiError } from "../core/api";
import { parseKitQr } from "../core/kit";
import { parseSecretKey } from "../core/keys";
import { type DeviceJoin, JoinRefusedError, type VaultClient, WrongPasswordError } from "../core/vault";
import { BackInWarning, ForgotSheet, momentText, useBackIn } from "./BackIn";
import { Button, Callout, errorText, inputClass, Label, Modal, Spinner } from "./kit";
import { QrImage, scanQrFromCamera } from "./qr";

/** The terracotta tile whose shackle lifts. */
export function LockTile() {
  return (
    <span className="pw-locktile" aria-hidden>
      <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="4" y="11" width="16" height="10" rx="2.5" />
        <path className="pw-shackle" d="M7 11V7a5 5 0 0 1 10 0v4" />
      </svg>
    </span>
  );
}

export function LockScreen({ title, note, children, wrong, top }: { title: string; note?: ReactNode; children?: ReactNode; wrong?: number; top?: ReactNode }) {
  return (
    <main className="pw-lock">
      {top && <div className="absolute inset-x-0 top-0 pt-3">{top}</div>}
      <div className="pw-lockbox">
        <span key={wrong} data-wrong={wrong ? "" : undefined} className="pw-lockshake"><LockTile /></span>
        <h1 className="pw-h">{title}</h1>
        {note && <p className="-mt-2 text-[var(--text-muted)]">{note}</p>}
        {children}
      </div>
    </main>
  );
}

type UnlockProps = {
  vault: VaultClient;
  deviceName: string;
  notice?: string;
  onRetry?: () => void;
  onOpen: (password?: string) => void;
  hello?: () => Promise<void>;
  helloName?: string;
  delegate?: (password: string) => Promise<void>;
  passkey?: () => Promise<void>;
  pin?: (pin: string) => Promise<void>;
  kind: string;
  baseUrl: string;
};

export function Unlock({ vault, deviceName, notice, onRetry, onOpen, hello, helloName, delegate, passkey, pin, kind, baseUrl }: UnlockProps) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [wrong, setWrong] = useState(0);
  const [pinText, setPinText] = useState("");
  const [usePin, setUsePin] = useState(!!pin);
  const [forgot, setForgot] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const backIn = useBackIn(vault, forgot);
  const { mine, state } = backIn;
  useEffect(() => input.current?.focus({ preventScroll: true }), [usePin]);

  const fail = (e: unknown, text?: string) => {
    setError(text ?? errorText(e));
    setWrong((n) => n + 1);
    input.current?.select();
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (usePin && pin) {
        await pin(pinText);
        return onOpen();
      }
      // Let the button turn first: this takes a moment on purpose.
      await new Promise((r) => setTimeout(r, 30));
      if (delegate) await delegate(password);
      else await vault.unlock(password);
      onOpen(password);
    } catch (err) {
      if (usePin) setPinText("");
      fail(err, err instanceof WrongPasswordError ? "That's not the right vault password. Try again." : undefined);
    } finally {
      setBusy(false);
    }
  };
  const quick = async (way: () => Promise<void>) => {
    setError("");
    try {
      await way();
      onOpen();
    } catch (e) {
      fail(e);
    }
  };
  const waiting = mine && ["waiting", "given"].includes(mine.request.state);
  const fingerprint = hello ? { label: `Use ${helloName ?? "Windows Hello"}`, run: () => quick(hello) } : passkey ? { label: "Use my passkey", run: () => quick(passkey) } : undefined;

  return (
    <LockScreen
      title="Passwords is locked"
      wrong={wrong}
      top={
        <>
          {state?.request && !waiting && <BackInWarning request={state.request} onStop={backIn.stop} />}
          {notice && <div className="pw-notice"><span>{notice}</span>{onRetry && <Button onClick={onRetry}>Try again</Button>}</div>}
        </>
      }
    >
      <form onSubmit={submit}>
        {usePin && pin ? (
          <input ref={input} className={inputClass} type="password" inputMode="numeric" aria-label="PIN" placeholder="PIN" autoComplete="off" value={pinText} onChange={(e) => setPinText(e.target.value)} aria-invalid={!!error || undefined} />
        ) : (
          <input ref={input} className={inputClass} type="password" aria-label="Vault password" placeholder="Vault password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={!!error || undefined} />
        )}
        {error && <p role="alert" className="text-[var(--danger-ink)]">{error}</p>}
        <Button kind="primary" type="submit" block busy={busy} disabled={usePin ? !pinText : !password}>Open</Button>
        {pin && <Button kind="ghost" block onClick={() => { setUsePin(!usePin); setError(""); }}>{usePin ? "Use my vault password" : "Use my PIN"}</Button>}
        {fingerprint && <Button kind="ghost" block onClick={() => void fingerprint.run()}>{fingerprint.label}</Button>}
      </form>
      {waiting ? (
        <button type="button" className="pw-nudge" data-testid="backin-mine" onClick={() => setForgot(true)}>
          <LifeBuoy className="h-6 w-6 shrink-0 text-[var(--text-muted)]" />
          <span className="min-w-0 flex-1">{mine.ready ? `${mine.request.helper} let you back in. Choose a new vault password.` : Date.now() >= new Date(mine.request.opens_at).getTime() ? `${mine.request.helper} can let you back in now.` : `${mine.request.helper} can let you back in ${momentText(mine.request.opens_at)}.`}</span>
        </button>
      ) : (
        <button type="button" className="ui-btn" data-variant="ghost" onClick={() => setForgot(true)}>Forgot it?</button>
      )}
      {forgot && <ForgotSheet vault={vault} backIn={backIn} deviceName={deviceName} kind={kind} baseUrl={baseUrl} fingerprint={fingerprint} onClose={() => setForgot(false)} onOpen={onOpen} />}
    </LockScreen>
  );
}

/** A device with nothing on it yet: the vault password alone, where the server has its locked copy
 *  of the key. Another device or the recovery sheet are behind "Other ways". */
export function JoinDevice({ vault, deviceName, kind, baseUrl, onReady }: { vault: VaultClient; deviceName: string; kind: string; baseUrl: string; onReady: (password: string) => void }) {
  const [ready, setReady] = useState(false);
  /** The server has a copy, but too many wrong passwords were tried. */
  const [locked, setLocked] = useState(false);
  /** The server has none: say how to get one, and look for it now and then. */
  const [none, setNone] = useState(false);
  const [sheet, setSheet] = useState<"ways" | "approve" | "kit" | "forgot" | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [wrong, setWrong] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const backIn = useBackIn(vault, sheet === "forgot");
  const waiting = backIn.mine && ["waiting", "given"].includes(backIn.mine.request.state);
  const blocked = locked || none;

  useEffect(() => {
    let live = true;
    const look = () =>
      vault.joinOffer().then(
        (o) => {
          if (!live) return;
          setLocked(o.locked);
          setNone(!o.offered);
          setReady(true);
        },
        () => live && setReady(true),
      );
    void look();
    const t = setInterval(() => blocked && void look(), 5000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [vault, blocked]);
  useEffect(() => input.current?.focus({ preventScroll: true }), [ready, blocked]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await new Promise((r) => setTimeout(r, 30));
      await vault.joinWithPassword(password);
      onReady(password);
    } catch (err) {
      setWrong((n) => n + 1);
      input.current?.select();
      if (err instanceof JoinRefusedError && err.locked) setLocked(true);
      else if (err instanceof JoinRefusedError && err.left !== undefined && err.left <= 5) {
        setError(`${err.message} ${err.left === 1 ? "One more wrong one" : `${err.left} more wrong ones`} and adding devices is locked.`);
      } else setError(err instanceof ApiError && err.status === 429 ? waitText(err) : errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <LockScreen title="Open your vault here" wrong={wrong} note={blocked ? undefined : "This device only needs your vault password."}>
      {!ready ? (
        <Spinner label="Loading…" />
      ) : blocked ? (
        <div className="grid w-full gap-3 text-left">
          {locked ? (
            <Callout kind="danger">
              <span data-testid="join-locked">Too many wrong passwords, so a new device can't be added with the password for now. Lift that in Passwords, Settings, Devices on a device you already use, or ask your admin. Your other devices still work.</span>
            </Callout>
          ) : (
            <Callout>
              <span data-testid="join-how">To need only your vault password here: on a device you already use, open Passwords, Settings, Devices, and type it there. This screen then asks for it by itself.</span>
            </Callout>
          )}
          <Button block kind="primary" onClick={() => setSheet("approve")}>Approve it from another device</Button>
          <Button block onClick={() => setSheet("kit")}>Use my recovery sheet</Button>
        </div>
      ) : (
        <form onSubmit={submit} data-testid="join-password">
          <input ref={input} className={inputClass} type="password" aria-label="Vault password" placeholder="Vault password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={!!error || undefined} />
          {error && <p role="alert" className="text-[var(--danger-ink)]">{error}</p>}
          <Button kind="primary" type="submit" block busy={busy} disabled={!password}>Open</Button>
          <p className="ui-small">Not the one you sign in to Promptly with.</p>
          <Button kind="ghost" block onClick={() => setSheet("ways")}>Other ways</Button>
        </form>
      )}
      <button type="button" className="ui-btn" data-variant="ghost" onClick={() => setSheet("forgot")}>{waiting ? `${backIn.mine!.request.helper} has been asked` : "Forgot it?"}</button>

      {sheet === "ways" && (
        <Modal title="Other ways" onClose={() => setSheet(null)}>
          <div className="grid gap-2">
            <Button block onClick={() => setSheet("approve")}>Approve it from another device</Button>
            <Button block onClick={() => setSheet("kit")}>Use my recovery sheet</Button>
          </div>
        </Modal>
      )}
      {sheet === "approve" && <ApproveMe vault={vault} deviceName={deviceName} onClose={() => setSheet(null)} onReady={onReady} />}
      {sheet === "kit" && <UseSheet vault={vault} onClose={() => setSheet(null)} onReady={onReady} />}
      {sheet === "forgot" && <ForgotSheet vault={vault} backIn={backIn} deviceName={deviceName} kind={kind} baseUrl={baseUrl} onKit={() => setSheet("kit")} onClose={() => setSheet(null)} onOpen={onReady} />}
    </LockScreen>
  );
}

function ApproveMe({ vault, deviceName, onClose, onReady }: { vault: VaultClient; deviceName: string; onClose: () => void; onReady: (password: string) => void }) {
  const [join, setJoin] = useState<DeviceJoin | null>(null);
  const [words, setWords] = useState<string[] | null>(null);
  const [status, setStatus] = useState<"" | "approved" | "denied">("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    vault.requestDevice(deviceName).then(setJoin, (e) => setError(errorText(e)));
  }, [vault, deviceName]);
  useEffect(() => {
    if (!join) return;
    let live = true;
    const tick = async () => {
      try {
        const s = await join.poll();
        if (!live) return;
        setWords(s.words);
        if (s.status === "approved" || s.status === "denied") return setStatus(s.status);
        setTimeout(tick, 2000);
      } catch (e) {
        if (live) setError(errorText(e));
      }
    };
    void tick();
    return () => {
      live = false;
    };
  }, [join]);
  const open = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await new Promise((r) => setTimeout(r, 30));
      await vault.unlock(password);
      onReady(password);
    } catch (err) {
      setError(err instanceof WrongPasswordError ? "That vault password isn't right." : errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Approve it from another device" onClose={onClose}>
      <div className="grid gap-4">
        {status === "approved" ? (
          <form onSubmit={open} className="grid gap-4">
            <p>Approved. Now your vault password.</p>
            <Label text="Vault password"><input className={inputClass} type="password" data-autofocus="" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Label>
            <Button kind="primary" type="submit" block busy={busy}>Open</Button>
          </form>
        ) : status === "denied" ? (
          <Callout kind="danger">Your other device said no.</Callout>
        ) : join ? (
          <>
            <p>On a device where your vault opens: Passwords, Settings, Devices. Point its camera at this square, or choose <strong>{deviceName}</strong> there. Its code is <span className="font-mono">{join.code}</span>.</p>
            <div className="justify-self-center"><QrImage text={join.qrText} size={180} /></div>
            {words ? (
              <div>
                <p className="pb-2">Both devices have to show these words:</p>
                <p className="pw-words" data-testid="safety-words">{words.join(" ")}</p>
              </div>
            ) : (
              <Spinner label="Waiting for your other device…" />
            )}
          </>
        ) : (
          !error && <Spinner label="Asking…" />
        )}
        {error && <Callout kind="danger">{error}</Callout>}
      </div>
    </Modal>
  );
}

function UseSheet({ vault, onClose, onReady }: { vault: VaultClient; onClose: () => void; onReady: (password: string) => void }) {
  const [secret, setSecret] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const raw = await parseSecretKey(secret);
      await new Promise((r) => setTimeout(r, 30));
      await vault.unlock(password, raw);
      onReady(password);
    } catch (err) {
      setError(err instanceof WrongPasswordError ? "That vault password or Secret Key isn't right." : errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const scan = async () => {
    try {
      const text = await scanQrFromCamera();
      const kit = text ? parseKitQr(text) : null;
      if (kit) setSecret(kit.secretKey);
      else if (text) setError("That square isn't from a recovery sheet.");
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <Modal title="Use my recovery sheet" onClose={onClose}>
      <form onSubmit={submit} className="grid gap-4">
        <Label text="Secret Key" hint="The long line on the sheet. It starts with PWK1.">
          <input className={`${inputClass} font-mono`} data-autofocus="" value={secret} autoComplete="off" spellCheck={false} onChange={(e) => setSecret(e.target.value)} />
        </Label>
        <Button onClick={() => void scan()}>Scan the square on it</Button>
        <Label text="Vault password">
          <input className={inputClass} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Label>
        {error && <Callout kind="danger">{error}</Callout>}
        <Button kind="primary" type="submit" block busy={busy} disabled={!secret || !password}>Open</Button>
      </form>
    </Modal>
  );
}

function waitText(e: ApiError): string {
  const minutes = Math.max(1, Math.ceil((e.retryAfter ?? 60) / 60));
  return `Too many wrong tries. Wait ${minutes === 1 ? "a minute" : `${minutes} minutes`}, then try again.`;
}
