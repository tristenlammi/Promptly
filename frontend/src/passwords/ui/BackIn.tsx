// Forgotten vault password: the three ways back, and the wait for a trusted person. Works on a
// locked device and on one that has nothing yet, as long as it's signed in to Promptly.
import { Fingerprint, LifeBuoy, ScrollText } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { confirm } from "../../components/shared/ConfirmDialog";
import type { BackinAsked, BackinMine, VaultClient } from "../core/vault";
import { Button, Callout, errorText, Modal, Spinner } from "./kit";
import { NewPasswordFields, useNewPassword } from "./NewPassword";
import { Face } from "./parts";
import { ResetVault } from "./Reset";

/** "Thursday at 6:20 pm". */
export function momentText(at: string | number, now = Date.now()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return `today at ${time}`;
  if (days === 1) return `tomorrow at ${time}`;
  if (days > 1 && days < 7) return `${d.toLocaleDateString(undefined, { weekday: "long" })} at ${time}`;
  return `${d.toLocaleDateString(undefined, { day: "numeric", month: "long" })} at ${time}`;
}

export type BackIn = {
  state: BackinMine | null;
  /** Asked from this very device. */
  mine: Awaited<ReturnType<VaultClient["pollBackin"]>>;
  refresh: () => Promise<void>;
  stop: () => Promise<void>;
};

export function useBackIn(vault: VaultClient, quick = false): BackIn {
  const [state, setState] = useState<BackinMine | null>(null);
  const [mine, setMine] = useState<BackIn["mine"]>(null);
  const refresh = useCallback(async () => {
    const [s, m] = await Promise.all([vault.backinState().catch(() => null), vault.pollBackin().catch(() => undefined)]);
    if (s) setState(s);
    if (m !== undefined) setMine(m);
  }, [vault]);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => document.visibilityState !== "hidden" && void refresh(), quick ? 4000 : 30_000);
    return () => clearInterval(t);
  }, [refresh, quick]);
  const stop = async () => {
    if (!state?.request) return;
    await vault.stopBackin(state.request.id);
    await vault.forgetBackin().catch(() => undefined);
    await refresh();
  };
  return { state, mine, refresh, stop };
}

/** Said on every device, opened or not: this may be somebody else, asking in your name. */
export function BackInWarning({ request, onStop }: { request: BackinAsked; onStop: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="pw-notice" data-kind="danger" role="alert" data-testid="backin-warning">
      <span>
        {request.helper} was asked, from {request.device_name || "another device"}, to help you back in and choose a new vault password. Wasn't that you? Then stop it, and change your Promptly password.
        {error && <><br />{error}</>}
      </span>
      <Button
        busy={busy}
        onClick={async () => {
          setBusy(true);
          setError("");
          await onStop().catch((e) => setError(errorText(e)));
          setBusy(false);
        }}
      >
        Stop it
      </Button>
    </div>
  );
}

function Way({ icon, title, detail, onClick, disabled }: { icon: ReactNode; title: string; detail: string; onClick?: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="pw-line" disabled={disabled} onClick={onClick}>
      <span className="mr-3 grid w-8 shrink-0 place-items-center text-[var(--text-muted)]">{icon}</span>
      <span className="pw-line-words"><span className="font-medium">{title}</span><span className="pw-line-label">{detail}</span></span>
    </button>
  );
}

export function ForgotSheet({ vault, backIn, deviceName, kind, baseUrl, onClose, onKit, fingerprint, onOpen }: {
  vault: VaultClient;
  backIn: BackIn;
  deviceName: string;
  kind: string;
  baseUrl: string;
  onClose: () => void;
  /** This device has no key yet: its sheet can bring it. */
  onKit?: () => void;
  /** This very device still opens without the password. */
  fingerprint?: { label: string; run: () => Promise<void> };
  onOpen: (password: string) => void;
}) {
  const [page, setPage] = useState<"ways" | "sheet" | "device" | "none">("ways");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const { state, mine } = backIn;
  if (mine && ["waiting", "given"].includes(mine.request.state)) return <Waiting vault={vault} backIn={backIn} onClose={onClose} onOpen={onOpen} />;
  const helpers = state?.helpers ?? [];
  const ask = async (h: { id: string; name: string }) => {
    setBusy(h.id);
    setError("");
    try {
      await vault.askBackin(h, deviceName);
      await backIn.refresh();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };
  if (page === "none") {
    return (
      <Modal title="Start again" onClose={onClose}>
        <ResetVault vault={vault} kind={kind} baseUrl={baseUrl} />
      </Modal>
    );
  }
  if (page === "sheet") {
    return (
      <Modal title="Your recovery sheet" onClose={onClose}>
        <div className="grid gap-4">
          <p>Look at the page you printed or saved when you made your vault. There's a line on it for your vault password. If you wrote it there, close this and type it.</p>
          <p>The long key on the sheet doesn't open your vault without that password. It's for a new device, when the password alone isn't enough.</p>
          {onKit && <Button block onClick={onKit}>Use the key on my sheet here</Button>}
          <Button kind="primary" block onClick={onClose}>Type my vault password</Button>
        </div>
      </Modal>
    );
  }
  if (page === "device") {
    return (
      <Modal title="A device that still opens" onClose={onClose}>
        <div className="grid gap-4">
          <p>If your phone or another computer opens your vault with a fingerprint, a passkey or Windows Hello, you can choose a new vault password there. Open Passwords on it, then Settings, Change my vault password, I forgot it.</p>
          {fingerprint && (
            <Button
              kind="primary"
              block
              onClick={async () => {
                setError("");
                await fingerprint.run().catch((e) => setError(errorText(e)));
              }}
            >
              {fingerprint.label}
            </Button>
          )}
          {error && <Callout kind="danger">{error}</Callout>}
        </div>
      </Modal>
    );
  }
  return (
    <Modal title="Getting back in" onClose={onClose}>
      <div className="grid gap-4" data-testid="forgot">
        <p>Nobody can look your vault password up, not even whoever runs the server. There are still {helpers.length ? "three" : "two"} ways back in.</p>
        {!state && <Spinner label="Looking…" />}
        <div className="pw-lines">
          {helpers.map((h) => (
            <Way key={h.id} icon={<Face id={h.user_id} name={h.name} />} title={`Ask ${h.name}`} detail={`${h.name} is your trusted person`} disabled={!!busy || !!state?.request} onClick={() => void ask(h)} />
          ))}
          <Way icon={<ScrollText className="h-5 w-5" />} title="Use my recovery sheet" detail="If you wrote your vault password on it" onClick={() => setPage("sheet")} />
          <Way icon={<Fingerprint className="h-5 w-5" />} title="Use a device that still opens" detail="With a fingerprint, a passkey or Windows Hello" onClick={() => setPage("device")} />
        </div>
        {busy && <Spinner label="Asking…" />}
        {state?.request && !mine && <Callout>{state.request.helper} has been asked already, from {state.request.device_name || "another device"}. Go on there.</Callout>}
        {error && <Callout kind="danger">{error}</Callout>}
        <button type="button" className="ui-btn justify-self-start !-ml-2" data-variant="ghost" onClick={() => setPage("none")}>None of these</button>
      </div>
    </Modal>
  );
}

/** Asked, and waiting. Then the words to compare, and a new vault password. */
function Waiting({ vault, backIn, onClose, onOpen }: { vault: VaultClient; backIn: BackIn; onClose: () => void; onOpen: (password: string) => void }) {
  const mine = backIn.mine!;
  const r = mine.request;
  const over = Date.now() >= new Date(r.opens_at).getTime();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fields = useNewPassword();
  const { refresh } = backIn;
  useEffect(() => {
    if (!over || mine.ready) return;
    const t = setInterval(() => void refresh(), 3000);
    return () => clearInterval(t);
  }, [over, mine.ready, refresh]);
  // Taking the keys off the server works once; a second press mustn't start another.
  const going = useRef(false);
  const finish = async (e: FormEvent) => {
    e.preventDefault();
    if (going.current) return;
    const problem = await fields.check();
    if (problem) return setError(problem);
    going.current = true;
    setBusy(true);
    setError("");
    await new Promise((x) => setTimeout(x, 30));
    try {
      (await vault.finishBackin(fields.password)).fill(0);
      onOpen(fields.password);
    } catch (err) {
      setError(errorText(err));
    } finally {
      going.current = false;
      setBusy(false);
    }
  };
  const stop = async () => {
    if (!(await confirm({ title: "Stop this?", message: `You'd have to ask ${r.helper} again and wait from the start.`, confirmLabel: "Stop it", cancelLabel: "Keep waiting", danger: true }))) return;
    await backIn.stop().catch((e) => setError(errorText(e)));
  };
  if (mine.ready) {
    return (
      <Modal title="Choose a new vault password" onClose={onClose}>
        <form className="grid gap-4" onSubmit={finish} data-testid="backin-finish">
          <p>{r.helper} let you back in. Your old vault password and your old recovery sheet stop working, and your other devices ask for the new password once.</p>
          <NewPasswordFields fields={fields} />
          {error && <Callout kind="danger">{error}</Callout>}
          <Button kind="primary" type="submit" block busy={busy} disabled={!fields.password || !fields.again}>Open my vault</Button>
        </form>
      </Modal>
    );
  }
  return (
    <Modal title={over ? `Call ${r.helper}` : `${r.helper} has been asked`} onClose={onClose}>
      <div className="grid gap-4" data-testid="backin-waiting">
        {over ? (
          <>
            <p>The wait is over. Call {r.helper}, or go to them, and read out these words. If they see the same ones in Passwords, under Family, they can let you back in.</p>
            <p className="pw-words" data-testid="backin-words">{mine.words.join(" ")}</p>
            <Spinner label={`Waiting for ${r.helper}…`} />
          </>
        ) : (
          <>
            <div className="pw-big">
              <LifeBuoy className="h-10 w-10 text-[var(--text-muted)]" aria-hidden />
              <h3><span className="first-letter:uppercase inline-block">{momentText(r.opens_at)}</span></h3>
              <p>From then {r.helper} can let you back in, and you choose a new vault password. Keep using this device: only here it goes on.</p>
            </div>
            <p className="ui-small">All your devices were told, so you can stop it if this wasn't you. If you remember your password in the meantime, just type it.</p>
          </>
        )}
        {error && <Callout kind="danger">{error}</Callout>}
        <div className="grid gap-2">
          <Button block kind="primary" onClick={onClose}>Okay</Button>
          <Button block kind="ghost" onClick={() => void stop()}>Stop asking</Button>
        </div>
      </div>
    </Modal>
  );
}

