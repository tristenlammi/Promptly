// Making a vault: what it is, a vault password, the recovery sheet, proof that the sheet is there,
// and what to do first. It can't finish before the sheet is saved and proven.
import { Check, Download, FileUp, KeyRound, MonitorSmartphone, Printer } from "lucide-react";
import { type FormEvent, useState } from "react";

import { buildKitPdf } from "../core/kit";
import { encodeSecretKey, lastGroup } from "../core/keys";
import { KDF_FLOOR, type KdfParams } from "../core/primitives";
import type { VaultClient } from "../core/vault";
import { Button, Callout, downloadBlob, errorText, inputClass, Label } from "./kit";
import { NewPasswordFields, useNewPassword } from "./NewPassword";
import { DrawnTick } from "./parts";
import { LockTile } from "./Unlock";

/** The KDF floor, raised a step if this device is quick. Run once at setup. */
async function calibrate(): Promise<KdfParams> {
  const { argon2 } = await import("../core/primitives");
  const start = performance.now();
  await argon2(new Uint8Array(16), new Uint8Array(16), KDF_FLOOR);
  const ms = performance.now() - start;
  if (ms < 180) return { ...KDF_FLOOR, m: 262144 };
  if (ms < 400) return { ...KDF_FLOOR, m: 131072 };
  return KDF_FLOOR;
}

/** The Secret Key on paper: save or print it, then type its last group. Used here and wherever a
 *  new sheet is due. */
export function SheetSteps({ encoded, serverUrl, username, onProven, busyLabel }: { encoded: string; serverUrl: string; username: string; onProven: () => Promise<void>; busyLabel?: string }) {
  const [saved, setSaved] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [step, setStep] = useState<"save" | "prove">("save");
  if (step === "prove") {
    return (
      <form
        className="grid gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (typed.trim().toUpperCase() !== lastGroup(encoded)) return setError("That's not the last group. Look at your sheet again.");
          setError("");
          setBusy(true);
          try {
            await onProven();
          } catch (err) {
            setError(errorText(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <p>To be sure you can get to it: type the last group of the Secret Key, from your sheet.</p>
        <Label text="Last group of your Secret Key">
          <input className={`${inputClass} font-mono uppercase`} autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </Label>
        {error && <Callout kind="danger">{error}</Callout>}
        <Button kind="primary" type="submit" block busy={busy} disabled={!typed}>{busyLabel ?? "Done"}</Button>
        <Button kind="ghost" block onClick={() => setStep("save")}>Show my sheet again</Button>
      </form>
    );
  }
  return (
    <div className="grid gap-4">
      <code data-testid="secret-key" className="pw-words select-all break-all font-mono !text-[14px]">{encoded}</code>
      <div className="flex flex-wrap gap-2">
        <Button
          kind={saved ? "plain" : "primary"}
          onClick={() => {
            downloadBlob(buildKitPdf({ secretKey: encoded, serverUrl, username, createdOn: new Date().toISOString().slice(0, 10) }), "Promptly-Passwords-Recovery-Sheet.pdf", "application/pdf");
            setSaved(true);
          }}
        >
          <Download className="h-4 w-4" /> Save my recovery sheet
        </Button>
        <Button onClick={() => { window.print(); setSaved(true); }}><Printer className="h-4 w-4" /> Print this page</Button>
      </div>
      <p className="ui-small">There's a line on it for your vault password. Write it there by hand if you're afraid of forgetting it, and lock the page away.</p>
      <Button kind={saved ? "primary" : "plain"} block disabled={!saved} onClick={() => setStep("prove")}>It's somewhere safe</Button>
    </div>
  );
}

type Props = { vault: VaultClient; username: string; preview: boolean; serverUrl: string; onDone: (password: string, first?: "transfer" | "promptly") => void };

export function Onboarding({ vault, username, preview, serverUrl, onDone }: Props) {
  const [step, setStep] = useState<"explain" | "password" | "sheet" | "next">("explain");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [encoded, setEncoded] = useState("");
  const [understood, setUnderstood] = useState(false);
  const fields = useNewPassword(username);

  const submitPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const problem = await fields.check();
    if (problem) return setError(problem);
    setError("");
    setBusy(true);
    try {
      await new Promise((r) => setTimeout(r, 30));
      const { secretKey } = await vault.setup(fields.password, await calibrate());
      setEncoded(await encodeSecretKey(secretKey));
      // The setup has just said so; it's only news to who had a vault before.
      await vault.store.setMeta("join_told", true);
      secretKey.fill(0);
      setStep("sheet");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const at = ["explain", "password", "sheet", "next"].indexOf(step);
  return (
    <main className="pw-lock">
      <div className="pw-setup">
        {step === "next" ? <DrawnTick /> : <LockTile />}
        <h1 className="pw-h">{["A safe place for your passwords", "Choose a vault password", "Your recovery sheet", "Your vault is ready"][at]}</h1>
        <div key={step} className="pw-setup-step">
          {step === "explain" && (
            <div className="grid gap-4">
              <p>One password opens your vault: your vault password. It's not the one you sign in to Promptly with, and it never leaves your device.</p>
              <p>Your server only keeps things it can't read. Not even whoever runs it can open your vault, or look your vault password up for you. So keep it somewhere you'll find it.</p>
              {preview && (
                <Callout kind="warn">
                  <strong className="font-semibold">Good to know before you start.</strong> This is new, and nobody from outside has checked its security yet. Start with logins that matter less, and keep your passwords somewhere else as well for now.
                </Callout>
              )}
              <label className="flex min-h-11 items-center gap-3">
                <input type="checkbox" className="h-5 w-5 shrink-0" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
                I understand: if I forget it, nobody can look it up
              </label>
              <Button kind="primary" block disabled={!understood} onClick={() => setStep("password")}>Continue</Button>
            </div>
          )}
          {step === "password" && (
            <form onSubmit={submitPassword} className="grid gap-4">
              <NewPasswordFields fields={fields} focus />
              {error && <Callout kind="danger">{error}</Callout>}
              <Button kind="primary" type="submit" block busy={busy} disabled={!fields.password || !fields.again}>Make my vault</Button>
              {busy && <p className="ui-small text-center">This takes a moment on purpose.</p>}
            </form>
          )}
          {step === "sheet" && (
            <div className="grid gap-4">
              <p>A new phone or computer only needs your vault password. If that ever isn't enough, it needs this key too. Save the sheet it's on, and print it if you can.</p>
              <SheetSteps
                encoded={encoded}
                serverUrl={serverUrl}
                username={username}
                onProven={async () => {
                  await vault.api.confirmKit();
                  setStep("next");
                }}
              />
            </div>
          )}
          {step === "next" && (
            <div className="grid gap-4">
              <div className="pw-lines">
                <button type="button" className="pw-line" onClick={() => onDone(fields.password, "transfer")}>
                  <FileUp className="mr-3 h-5 w-5 shrink-0 text-[var(--text-muted)]" />
                  <span className="pw-line-words"><span className="font-medium">Bring in my passwords</span><span className="pw-line-label">From your browser or another app</span></span>
                </button>
                <a className="pw-line" href="/apps/install" target="_blank" rel="noopener noreferrer">
                  <MonitorSmartphone className="mr-3 h-5 w-5 shrink-0 text-[var(--text-muted)]" />
                  <span className="pw-line-words"><span className="font-medium">Get Promptly for Windows and Android</span><span className="pw-line-label">They fill your passwords in for you</span></span>
                </a>
                <button type="button" className="pw-line" onClick={() => onDone(fields.password, "promptly")}>
                  <KeyRound className="mr-3 h-5 w-5 shrink-0 text-[var(--text-muted)]" />
                  <span className="pw-line-words"><span className="font-medium">Save my Promptly login</span><span className="pw-line-label">So it's filled in on your other devices</span></span>
                </button>
              </div>
              <p className="ui-small">Naming a trusted person takes a minute: they can help you if you forget your vault password. It's under Settings, If I get locked out.</p>
              <Button kind="primary" block onClick={() => onDone(fields.password)}><Check className="h-4 w-4" /> Open my vault</Button>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
