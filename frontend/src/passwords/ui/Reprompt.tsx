// An entry can ask for the vault password again before it's shown, copied or changed. It keeps a
// passer-by out at an unlocked vault; the entry itself is encrypted as everything is.
import { type FormEvent, useState } from "react";

import { Button, Callout, inputClass, Label, Modal, useVault } from "./kit";

export function Reprompt({ title, onDone }: { title: string; onDone: (ok: boolean) => void }) {
  const { vault } = useVault();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    await new Promise((r) => setTimeout(r, 30));
    if (await vault.checkPassword(password)) return onDone(true);
    setError("That vault password isn't right.");
    setBusy(false);
  };
  return (
    <Modal title="Your vault password" small onClose={() => onDone(false)}>
      <form className="grid gap-4" onSubmit={submit}>
        <p>{title} asks for it first.</p>
        <Label text="Vault password"><input className={inputClass} data-autofocus="" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Label>
        {error && <Callout kind="danger">{error}</Callout>}
        <Button kind="primary" type="submit" block busy={busy} disabled={!password}>Open it</Button>
      </form>
    </Modal>
  );
}
