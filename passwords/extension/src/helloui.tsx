// Windows Hello in the desktop app's browser: the button on the unlock screens, and the one
// question after an unlock. Shared by the panel and the vault page.
import { useEffect, useState } from "react";

import { APP_BUILD, COMPUTER, ext, HELLO } from "./rpc";

export type HelloState = { available: boolean; on: boolean; offer: boolean };

async function call<T>(m: unknown): Promise<T> {
  const r = (await ext.runtime.sendMessage(m)) as { ok: boolean; r?: T; error?: string };
  if (!r?.ok) throw new Error(r?.error ?? "No answer from Passwords");
  return r.r as T;
}

export const helloState = () => (APP_BUILD ? call<HelloState>({ t: "helloState" }) : Promise.resolve({ available: false, on: false, offer: false }));
export const helloUnlock = async () => (await call<{ ok: boolean }>({ t: "helloUnlock" })).ok;

/** "Open with Windows Hello next time?", once. They've just opened the vault, so it's theirs to say. */
export function HelloOffer({ className = "", onDone }: { className?: string; onDone?: () => void }) {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    helloState().then((s) => setShow(s.offer)).catch(() => undefined);
  }, []);
  if (!show) return null;
  const done = () => {
    setShow(false);
    onDone?.();
  };
  return (
    <div data-testid="hello-offer" className={`flex flex-col gap-2 rounded-[18px] bg-[var(--over)] p-4 text-[14px] text-[var(--text)] ${className}`}>
      <p className="font-semibold">Unlock with {HELLO} next time?</p>
      <p className="text-[12.5px] text-[var(--text-muted)]">{HELLO === "Touch ID" ? "Your finger or this Mac's password" : "Your face, finger or this computer's PIN"} opens your vault here. Your vault password still works, and you'll need it if you change it or set up another device.</p>
      {error && <p role="alert" className="text-xs text-[var(--danger)]">{error}</p>}
      <div className="flex gap-2">
        <button
          type="button"
          className="btn-primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError("");
            call({ t: "helloSet", on: true })
              .then(done)
              .catch((e) => setError(e instanceof Error ? e.message : `${HELLO} didn't turn on`))
              .finally(() => setBusy(false));
          }}
        >
          {busy ? `Waiting for ${COMPUTER}…` : "Turn it on"}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void call({ t: "helloLater" }).finally(done)}>Not now</button>
      </div>
    </div>
  );
}
