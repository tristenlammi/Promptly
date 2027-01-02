// Getting in: the vault password, the shorter ways, new devices, and what's behind all of it.
import { Fingerprint, KeyRound, Lock } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";

import { confirm } from "../../components/shared/ConfirmDialog";
import { ToggleRow } from "../../components/shared/Toggle";
import { createPasskeyUnlock, openPasskeyUnlock, type PasskeyUnlock } from "../core/connections";
import { checkPasskeyPin, clearPinTries, makePinVerifier, passkeyPinOf, PIN_LOCKED_TEXT, pinProblem, savePasskeyPin } from "../core/passkeypin";
import type { JoinStatus } from "../core/api";
import { KitGate } from "./Connections";
import { Button, Callout, errorText, inputClass, Label, Modal, useVault } from "./kit";
import { NewPasswordFields, useNewPassword } from "./NewPassword";
import { EndRow, Page } from "./Page";
import { stampText } from "./parts";
import type { Platform } from "./platform";
import type { VaultClient } from "../core/vault";

/** Something that needs the vault password once more. */
export function PasswordSheet({ title, children, label, danger, onGo, onClose }: { title: string; children?: ReactNode; label: string; danger?: boolean; onGo: (password: string) => Promise<void>; onClose: () => void }) {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    // Lets the button show it's busy before the key's stretched.
    await new Promise((r) => setTimeout(r, 30));
    try {
      await onGo(pw);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Modal title={title} onClose={onClose}>
      <form className="grid gap-4" onSubmit={submit}>
        {children}
        <Label text="Your vault password">
          <input className={inputClass} type="password" data-autofocus="" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} />
        </Label>
        {error && <Callout kind="danger">{error}</Callout>}
        <Button kind={danger ? "danger" : "primary"} type="submit" block busy={busy} disabled={!pw}>{label}</Button>
      </form>
    </Modal>
  );
}

/** What holds a secret made from the old password or key stops working, so it's put away. */
async function forgetShortcuts(platform: Platform, vault: VaultClient) {
  await platform.hello?.disable().catch(() => undefined);
  await vault.store.setMeta("hello_enabled", false);
  await vault.store.deleteMeta("passkey_unlock");
  platform.pin?.clear();
}

// ---- The vault password ----------------------------------------------------------------

/** The ways this device opens without the password that prove it's its owner: not a PIN (D200). */
function useProof() {
  const { vault, platform } = useVault();
  const [proof, setProof] = useState<{ label: string; ask: () => Promise<Uint8Array | null> } | null>(null);
  useEffect(() => {
    void (async () => {
      if (platform.hello && (await vault.store.getMeta<boolean>("hello_enabled")) && (await platform.hello.available())) return setProof({ label: `Use ${platform.hello.name ?? "Windows Hello"}`, ask: () => platform.hello!.unlock() });
      const saved = await vault.store.getMeta<PasskeyUnlock>("passkey_unlock");
      if (saved) setProof({ label: "Use my passkey", ask: () => openPasskeyUnlock(saved) });
    })();
  }, [vault, platform]);
  return proof;
}

export function PasswordPage() {
  const { vault, platform, toast, up } = useVault();
  const fields = useNewPassword();
  const proof = useProof();
  const [current, setCurrent] = useState("");
  const [forgot, setForgot] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const change = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    const problem = await fields.check();
    if (problem) return setError(problem);
    setBusy(true);
    await new Promise((r) => setTimeout(r, 30));
    try {
      if (forgot) {
        const secret = await proof!.ask();
        if (!secret) return;
        try {
          await vault.changeForgotten(secret, fields.password);
        } finally {
          secret.fill(0);
        }
      } else await vault.changePassword(current, fields.password);
      await forgetShortcuts(platform, vault);
      await vault.store.setMeta("weak_password", false);
      setCurrent("");
      fields.clear();
      toast("Your vault password is changed");
      up("settings");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page title="Change my vault password" parent="settings" testId="change-password">
      <form className="grid gap-5" onSubmit={change}>
        {forgot ? (
          <Callout>Choose a new one. This device then asks for {proof!.label === "Use my passkey" ? "your passkey" : (platform.hello?.name ?? "Windows Hello")}, to be sure it's you.</Callout>
        ) : (
          <Label text="Your vault password now">
            <input className={inputClass} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </Label>
        )}
        <NewPasswordFields fields={fields} />
        {error && <Callout kind="danger">{error}</Callout>}
        <Button kind="primary" type="submit" block busy={busy} disabled={(!forgot && !current) || !fields.password || !fields.again}>Change it</Button>
      </form>
      <p className="ui-small">Your other devices ask for the new one the next time they open. A fingerprint, PIN or passkey has to be turned on again. Nothing in your vault changes.</p>
      {forgot ? (
        <Button kind="ghost" className="justify-self-start !-ml-2" onClick={() => setForgot(false)}>I remember it after all</Button>
      ) : proof ? (
        <Button kind="ghost" className="justify-self-start !-ml-2" onClick={() => { setCurrent(""); setForgot(true); }}>I forgot it</Button>
      ) : (
        <p className="ui-small">Forgot it? A device that opens with a passkey or Windows Hello can choose a new one here. Or your trusted person can help, from the lock screen.</p>
      )}
    </Page>
  );
}

// ---- Shorter ways in ---------------------------------------------------------------------

export function UnlockPage() {
  const { platform } = useVault();
  return (
    <Page title="Open without the password" parent="settings" sub="Quicker ways in, on this device only. Your vault password always works too, and new devices ask for it.">
      <div className="ui-list">
        <HelloRow />
        <PasskeyUnlockRow />
        <PinRow />
      </div>
      {platform.pinControls}
      <p className="ui-small px-1">On your phone, turn on the fingerprint in Promptly for Android, under Passwords, Settings.</p>
    </Page>
  );
}

function HelloRow() {
  const { vault, platform, toast } = useVault();
  const [state, setState] = useState<{ can: boolean; on: boolean } | null>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    void Promise.all([platform.hello?.available() ?? false, vault.store.getMeta<boolean>("hello_enabled")]).then(([can, on]) => setState({ can, on: !!on }));
  }, [vault, platform]);
  if (!state?.can) return null;
  const name = platform.hello?.name ?? "Windows Hello";
  const set = async (on: boolean) => {
    await vault.store.setMeta("hello_enabled", on);
    setState({ can: true, on });
  };
  return (
    <>
      <ToggleRow
        leading={<Fingerprint className="h-[19px] w-[19px]" />}
        title={name}
        detail={name === "Windows Hello" ? "Your face, fingerprint or Windows PIN" : "Your fingerprint or this Mac's password"}
        checked={state.on}
        onChange={(on) => (on ? setAsking(true) : void platform.hello!.disable().then(() => set(false)).catch((e) => toast(errorText(e), "err")))}
      />
      {asking && (
        <PasswordSheet
          title={`Turn on ${name}`}
          label="Turn it on"
          onClose={() => setAsking(false)}
          onGo={async (pw) => {
            const raw = await vault.exportUnlockSecret(pw);
            await platform.hello!.enable(raw);
            raw.fill(0);
            await set(true);
            setAsking(false);
            toast(`${name} opens your vault now`);
          }}
        />
      )}
    </>
  );
}

/** Web only. It's tried out before it's relied on, and the vault password always works. */
function PasskeyUnlockRow() {
  const { vault, platform, toast } = useVault();
  const [saved, setSaved] = useState<PasskeyUnlock | null | undefined>(undefined);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    void vault.store.getMeta<PasskeyUnlock>("passkey_unlock").then((v) => setSaved(v ?? null));
  }, [vault]);
  if (platform.kind !== "web" || saved === undefined || !window.PublicKeyCredential) return null;
  return (
    <div data-testid="passkey-unlock">
      <ToggleRow
        leading={<Fingerprint className="h-[19px] w-[19px]" />}
        title="A passkey"
        detail="Your fingerprint or face, where this browser can. It's tried out first"
        checked={!!saved}
        onChange={(on) => {
          if (on) return setAsking(true);
          void vault.store.deleteMeta("passkey_unlock").then(() => setSaved(null));
        }}
      />
      {asking && (
        <PasswordSheet
          title="Open with a passkey"
          label="Make the passkey"
          onClose={() => setAsking(false)}
          onGo={async (pw) => {
            const secret = await vault.exportUnlockSecret(pw);
            const made = await createPasskeyUnlock(vault.userId ?? "", secret).finally(() => secret.fill(0));
            if (!made) throw new Error("This browser or passkey can't do this. The passkey it made can't open anything, so you can delete it. Your vault password still works.");
            await vault.store.setMeta("passkey_unlock", made);
            setSaved(made);
            setAsking(false);
            toast("Your passkey opens this vault here now");
          }}
        />
      )}
    </div>
  );
}

/** A shorter way back in, for this run of the app. */
function PinRow() {
  const { vault, platform, toast } = useVault();
  const [on, setOn] = useState(!!platform.pin?.has());
  const [asking, setAsking] = useState(false);
  const [pin, setPin] = useState("");
  if (!platform.pin) return null;
  return (
    <div data-testid="pin">
      <ToggleRow
        leading={<KeyRound className="h-[19px] w-[19px]" />}
        title="A short PIN"
        detail="Until you close the app. Five wrong tries and it's gone"
        checked={on}
        onChange={(v) => {
          if (v) return setAsking(true);
          platform.pin!.clear();
          setOn(false);
        }}
      />
      {asking && (
        <PasswordSheet
          title="Choose a PIN"
          label="Set PIN"
          onClose={() => setAsking(false)}
          onGo={async (pw) => {
            const secret = await vault.exportUnlockSecret(pw);
            await platform.pin!.set(pin, secret).finally(() => secret.fill(0));
            setPin("");
            setOn(true);
            setAsking(false);
            toast("PIN set");
          }}
        >
          <p>It's weaker than your vault password, so it only works on this device and only until you close the app.</p>
          <Label text="PIN, 6 to 12 digits"><input className={inputClass} type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} /></Label>
        </PasswordSheet>
      )}
    </div>
  );
}

// ---- The passkey PIN -------------------------------------------------------------------------

/** Asked before every passkey sign-in and every new passkey, in the Windows app and on Android.
 *  Synced, so it's the same everywhere. Changing it takes the vault password or the PIN it
 *  replaces, and wrong PINs here count the same as in the passkey window. */
export function PasskeyPinPage() {
  const { vault, version, bump, toast, lock, up } = useVault();
  const [isSet, setIsSet] = useState<boolean | null>(null);
  const [proof, setProof] = useState("");
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void version;
    void passkeyPinOf(vault).then((v) => setIsSet(!!v));
  }, [vault, version]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    const problem = pinProblem(pin);
    if (problem) return setError(problem);
    if (pin !== again) return setError("Those two aren't the same.");
    setBusy(true);
    try {
      const current = await passkeyPinOf(vault);
      let ok = await vault.checkPassword(proof);
      if (!ok && current && /^\d+$/.test(proof)) {
        const r = await checkPasskeyPin(vault.store, current, proof);
        if (!r.ok && r.left === 0) {
          toast(PIN_LOCKED_TEXT, "err");
          await lock();
          return;
        }
        if (!r.ok) return setError(`That isn't your vault password or your passkey PIN. ${r.left} ${r.left === 1 ? "try" : "tries"} left before your vault locks.`);
        ok = true;
      }
      if (!ok) return setError(current ? "That isn't your vault password or your passkey PIN." : "That vault password isn't right.");
      await savePasskeyPin(vault, await makePinVerifier(pin));
      await clearPinTries(vault.store);
      setProof("");
      setPin("");
      setAgain("");
      setIsSet(true);
      bump();
      toast(current ? "Passkey PIN changed" : "Passkey PIN set");
      up("settings");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page
      title="Passkey PIN"
      parent="settings"
      sub={isSet ? "Asked each time you sign in with a passkey or make one, on all your devices. Five wrong in a row locks your vault." : "Asked before a passkey is used. You're asked to choose one the first time, or you can do it here."}
    >
      <form data-testid="passkey-pin" onSubmit={save} className="grid gap-4">
        <Label text={isSet ? "Vault password, or your passkey PIN now" : "Vault password"}>
          <input data-testid="passkey-pin-proof" className={inputClass} type="password" autoComplete="current-password" value={proof} onChange={(e) => setProof(e.target.value)} />
        </Label>
        <Label text="New passkey PIN" hint="4 to 12 digits, and not an easy one like 1234.">
          <input data-testid="passkey-pin-new" className={inputClass} type="password" inputMode="numeric" autoComplete="off" maxLength={12} value={pin} onChange={(e) => setPin(e.target.value)} />
        </Label>
        <Label text="Type the new PIN again">
          <input data-testid="passkey-pin-again" className={inputClass} type="password" inputMode="numeric" autoComplete="off" maxLength={12} value={again} onChange={(e) => setAgain(e.target.value)} />
        </Label>
        {error && <Callout kind="danger">{error}</Callout>}
        <Button kind="primary" type="submit" block busy={busy} disabled={isSet === null || !proof || !pin || !again}>{isSet ? "Change passkey PIN" : "Set passkey PIN"}</Button>
      </form>
    </Page>
  );
}

// ---- New devices ---------------------------------------------------------------------------

/** Whether the password alone is enough on a new device, and lifting a lock on that. */
export function JoinPanel() {
  const { vault, toast } = useVault();
  const [state, setState] = useState<(JoinStatus & { on: boolean }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => vault.joinState().then(setState, () => setState(null)), [vault]);
  // Not after every sync, which can be many a minute: only when the switch itself moved.
  const turned = vault.joinSwitch;
  useEffect(() => {
    void load();
  }, [load, turned]);
  if (!state) return null;
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      // Decided, either way: nothing left to ask on the other screens.
      await vault.store.setMeta("join_wanted", false);
      toast(done);
    } finally {
      await load();
      setBusy(false);
    }
  };
  const working = state.on && state.saved;
  return (
    <div data-testid="join-panel" className="grid gap-3">
      {state.locked_at && (
        <Callout kind="danger">
          <p className="mb-2">Locked since {stampText(state.locked_at)}: someone signed in to your Promptly account typed ten wrong vault passwords on a new device. If that wasn't you, change your Promptly password first.</p>
          <Button disabled={busy} onClick={() => run(() => vault.api.joinLift(), "Unlocked").catch((e) => setError(errorText(e)))}>It was me, unlock it</Button>
        </Callout>
      )}
      <div className="ui-list">
        <ToggleRow
          leading={<Lock className="h-[19px] w-[19px]" />}
          title="Add devices with my vault password"
          detail={working ? "A new phone or computer needs nothing else" : state.available ? "Now a new one needs a yes from another device, or your recovery sheet" : "This server isn't set up for it"}
          checked={working}
          disabled={busy || (!state.available && !working)}
          onChange={(on) => (on ? setAsking(true) : void run(() => vault.setJoin(false), "New devices ask another device now").catch((e) => setError(errorText(e))))}
        />
      </div>
      <p className="ui-small px-1">For this, your server keeps your Secret Key, locked with your vault password and with a key that's in no backup. Someone who took the whole server would then have only your password left to guess, so a strong one matters. After ten wrong tries it locks, until you or an admin lifts that.</p>
      {error && <Callout kind="danger">{error}</Callout>}
      {asking && (
        <PasswordSheet
          title="Only my vault password"
          label="Allow it"
          onClose={() => setAsking(false)}
          onGo={async (pw) => {
            await run(() => vault.setJoin(true, pw), "New devices need only your vault password");
            setAsking(false);
          }}
        >
          <p>From now on you can add a phone or computer by signing in and typing your vault password.</p>
        </PasswordSheet>
      )}
    </div>
  );
}

// ---- Keys and travel ---------------------------------------------------------------------------

/** Stronger stretching, or a whole new Secret Key. */
export function KeysPage() {
  const { vault, toast, platform } = useVault();
  const [account, setAccount] = useState<{ kdf: { m: number; t: number; p: number; alg: "argon2id" } } | null>(null);
  const [asking, setAsking] = useState<"key" | "memory" | null>(null);
  const [newKit, setNewKit] = useState(false);
  const load = useCallback(() => vault.store.getAccount().then((a) => setAccount(a ?? null)), [vault]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!account) return null;
  const mib = Math.round(account.kdf.m / 1024);
  return (
    <Page title="Keys" parent="settings" sub="What's behind your vault password. You'll rarely need this." testId="keys">
      {vault.kdfBelowMinimum(account) && <Callout kind="warn">Your server now asks for a stronger lock than this vault has. Make it stronger below.</Callout>}
      <div className="ui-list">
        <EndRow title="Harder to guess at" detail={`Your password is stretched with ${mib} MB of memory, ${account.kdf.t} times over. More is safer, and opens slower on older devices.`}>
          <Button disabled={account.kdf.m >= 1048576} onClick={() => setAsking("memory")}>Use {mib * 2} MB</Button>
        </EndRow>
        <EndRow title="A new Secret Key" detail="For when somebody may have seen your recovery sheet. The old sheet stops working, and your other devices have to be added again.">
          <Button onClick={() => setAsking("key")}>Make one</Button>
        </EndRow>
      </div>
      <p className="ui-small px-1">After either, a fingerprint, PIN or passkey has to be turned on again. If somebody has your vault password and an older copy of your vault, a new key doesn't stop them: change the passwords in it.</p>
      {asking && (
        <PasswordSheet
          title={asking === "key" ? "A new Secret Key" : "Harder to guess at"}
          label={asking === "key" ? "Make a new one" : "Change it"}
          onClose={() => setAsking(null)}
          onGo={async (pw) => {
            if (asking === "key") (await vault.rotateSecretKey(pw)).fill(0);
            else await vault.upgradeKdf(pw, { ...account.kdf, m: Math.min(account.kdf.m * 2, 1048576) });
            await forgetShortcuts(platform, vault);
            await load();
            if (asking === "key") setNewKit(true);
            else toast("Your vault is harder to guess at now");
            setAsking(null);
          }}
        >
          {asking === "key" && <p>Your old recovery sheet stops working. You save a new one right after this.</p>}
        </PasswordSheet>
      )}
      {newKit && <KitGate fresh onDone={() => setNewKit(false)} />}
    </Page>
  );
}

/** Travel mode: chosen vaults come off this device until you're back. */
export function TravelPage() {
  const { vault, version, bump, toast, people } = useVault();
  const [vaults, setVaults] = useState<Awaited<ReturnType<typeof vault.vaults>>>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => vault.vaults().then(setVaults), [vault]);
  useEffect(() => {
    void load();
  }, [load, version]);
  const hidden = vaults.filter((v) => v.hidden);
  const start = async () => {
    setError("");
    if (!(await confirm({ title: "Take them off this device?", message: "They stay on your server, and come back when you turn travel mode off with your vault password.", confirmLabel: "Take them off" }))) return;
    try {
      await vault.setTravelHidden(chosen);
      setChosen([]);
      bump();
      await load();
      toast("They're off this device");
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <Page title="Travel mode" parent="settings" testId="travel" sub="Takes what you choose off this device, so somebody looking through it at a border can't find it, even if you open your vault for them.">
      {hidden.length > 0 ? (
        <>
          <Callout kind="warn">Off this device: {hidden.map((v) => (v.kind === "personal" ? "your own" : v.displayName)).join(", ")}.</Callout>
          <Button kind="primary" block onClick={() => setAsking(true)}>Bring them back</Button>
        </>
      ) : (
        <>
          <div className="ui-list">
            {vaults.filter((v) => v.accepted || v.kind === "personal").map((v) => (
              <ToggleRow key={v.id} title={v.kind === "personal" ? "What's only yours" : vault.isDirect(v.id) ? `Shared with ${people.nameOf(v.id)}` : v.displayName} checked={chosen.includes(v.id)} onChange={(on) => setChosen(on ? [...chosen, v.id] : chosen.filter((x) => x !== v.id))} />
            ))}
          </div>
          <Button kind="primary" block disabled={!chosen.length} onClick={() => void start()}>Take them off this device</Button>
        </>
      )}
      <p className="ui-small px-1">It only helps if whoever looks can't reach your server, and if you don't turn it off for them.</p>
      {error && <Callout kind="danger">{error}</Callout>}
      {asking && (
        <PasswordSheet
          title="Bring them back"
          label="Bring them back"
          onClose={() => setAsking(false)}
          onGo={async (pw) => {
            await vault.endTravel(pw);
            setAsking(false);
            bump();
            await load();
            toast("Everything's back");
          }}
        />
      )}
    </Page>
  );
}
