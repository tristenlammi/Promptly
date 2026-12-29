// Starting over, for when nothing opens the vault any more.
import { useState } from "react";

import type { VaultClient } from "../core/vault";
import { Button, Callout, errorText, inputClass, Label, Modal } from "./kit";

/** Only for someone who can't unlock, so it's on the lock screen as well. It needs a real
 *  Promptly sign-in, which a device token isn't, so other clients send you to the website. */
export function ResetVault({ vault, kind, baseUrl }: { vault: VaultClient; kind: string; baseUrl: string }) {
  const [open, setOpen] = useState(false);
  const [confirmText, setConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      await vault.api.reset({ confirm: confirmText, password: password || undefined, totp_code: code || undefined });
      await vault.store.clear();
      location.reload();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <div className="grid gap-4">
      <p>If nothing else opens your vault, you can start with an empty one. Everything in the old one is destroyed for good, and nobody can undo that.</p>
      {kind === "web" ? (
        <Button kind="danger" className="w-fit" onClick={() => setOpen(true)}>Destroy my vault and start again</Button>
      ) : (
        <p>Do this from Promptly in your browser, at <span className="font-mono">{baseUrl}/passwords</span>, where you can sign in.</p>
      )}
      {open && (
        <Modal title="Destroy this vault?" onClose={() => setOpen(false)}>
          <form onSubmit={submit} className="grid gap-4">
            <Callout kind="danger">Everything in your personal vault will be gone. This can't be undone.</Callout>
            <Label text="Your Promptly sign-in password"><input className={inputClass} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Label>
            <Label text="Your Promptly sign-in code, if you use one"><input className={inputClass} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} /></Label>
            <Label text="Type DELETE MY VAULT"><input className={inputClass} value={confirmText} onChange={(e) => setConfirm(e.target.value)} /></Label>
            {error && <Callout kind="danger">{error}</Callout>}
            <Button kind="danger" block type="submit" disabled={confirmText !== "DELETE MY VAULT"}>Destroy my vault</Button>
          </form>
        </Modal>
      )}
    </div>
  );
}
