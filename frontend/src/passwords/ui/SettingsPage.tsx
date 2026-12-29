// Settings: how the vault opens, moving in and out, the way back in, and the rare tools.
import { FileUp, FolderInput, LifeBuoy, MonitorSmartphone, Palette, RefreshCw, ShieldCheck, Trash2, Users } from "lucide-react";
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo, useState } from "react";

import { Segmented } from "../../components/shared/Segmented";
import { ToggleRow } from "../../components/shared/Toggle";
import { confirm } from "../../components/shared/ConfirmDialog";
import type { ActivityOut, DeviceOut, DeviceRequestOut } from "../core/api";
import { DEFAULT_PASSPHRASE, DEFAULT_PASSWORD, generatePassphrase, generatePassword, generatePin, generateUsername, plusAddress } from "../core/generator";
import type { Layout } from "../core/look";
import type { Item } from "../core/model";
import type { EmergencyOut } from "../core/vault";
import { JoinPanel, KeysPage, PasskeyPinPage, PasswordPage, PasswordSheet, TravelPage, UnlockPage } from "./Access";
import { KitGate, VaultIconsToggle } from "./Connections";
import { Button, Callout, CopyButton, errorText, inputClass, Label, Modal, SecretText, Spinner, useVault } from "./kit";
import { recoveryDue } from "./notices";
import { EndRow, GoRow, Group, Page } from "./Page";
import { dayText, Tile } from "./parts";
import { decodeQrFile, scanQrFromCamera } from "./qr";
import { ResetVault } from "./Reset";
import { StrengthMeter } from "./Strength";
import { TOOLS } from "./tools";
import { ExportPage, TransferScreen } from "./Transfer";

const AliasesScreen = lazy(() => import("./Aliases").then((m) => ({ default: m.AliasesScreen })));
const SendsScreen = lazy(() => import("./Sends").then((m) => ({ default: m.SendsScreen })));
const BookmarksScreen = lazy(() => import("./Bookmarks").then((m) => ({ default: m.BookmarksScreen })));
const BrowserSyncScreen = lazy(() => import("./BrowserSync").then((m) => ({ default: m.BrowserSyncScreen })));

export function SettingsPage({ page }: { page: string }) {
  const one = pageFor(page);
  return <Suspense fallback={<Page title="" parent="settings"><Spinner label="Loading…" /></Page>}>{one}</Suspense>;
}

function pageFor(page: string): ReactNode {
  switch (page) {
    case "look":
      return <LookPage />;
    case "password":
      return <PasswordPage />;
    case "unlock":
      return <UnlockPage />;
    case "passkeys":
      return <PasskeyPinPage />;
    case "keys":
      return <KeysPage />;
    case "travel":
      return <TravelPage />;
    case "backin":
      return <BackInPage />;
    case "backup":
      return <ExportPage />;
    case "filling":
      return <FillingPage />;
    case "about":
      return <AboutPage />;
    case "tools":
      return <ToolsPage />;
    case "generator":
      return <GeneratorPage />;
    case "aliases":
      return <AliasesScreen />;
    case "sends":
      return <SendsScreen />;
    case "bookmarks":
      return <BookmarksScreen />;
    case "browser-sync":
      return <BrowserSyncScreen />;
    case "trash":
      return <TrashPage />;
    case "devices":
      return <DevicesPage />;
    case "activity":
      return <ActivityPage />;
    case "transfer":
      return <TransferScreen />;
    default:
      return <Settings />;
  }
}

const LOCK_AFTER = [1, 5, 15, 30, 60, 240, 0];
const CLEAR_AFTER = [10, 30, 60, 120, 300];
const minutesText = (n: number) => (n === 0 ? "Never" : n < 60 ? `${n} min` : n % 60 ? `${Math.floor(n / 60)} h ${n % 60} min` : `${n / 60} h`);
const secondsText = (n: number) => (n < 60 ? `${n} seconds` : n % 60 ? `${n} seconds` : `${n / 60} ${n === 60 ? "minute" : "minutes"}`);

/** Everything people come here for, one line each. */
function Settings() {
  const { vault, version, settings, setSettings, platform, go, look, check, people, preview } = useVault();
  const [devices, setDevices] = useState<number | null>(null);
  const [helper, setHelper] = useState<string | null>(null);
  useEffect(() => {
    void vault.api.devices().then((d) => setDevices(d.filter((x) => !x.revoked_at).length)).catch(() => undefined);
    void vault.trustedList().then((t) => setHelper(t.find((x) => x.grantor_id === vault.userId && x.state === "ready")?.grantee ?? "")).catch(() => undefined);
  }, [vault]);
  const deleted = useMemo(() => {
    void version;
    return vault.trash().length;
  }, [vault, version]);
  const locks = LOCK_AFTER.includes(settings.autoLockMinutes) ? LOCK_AFTER : [...LOCK_AFTER.slice(0, -1), settings.autoLockMinutes].sort((a, b) => a - b).concat(0);
  const clears = CLEAR_AFTER.includes(settings.clipboardSeconds) ? CLEAR_AFTER : [...CLEAR_AFTER, settings.clipboardSeconds].sort((a, b) => a - b);
  const wallet = look.layout === "wallet";
  return (
    <Page title="Settings" testId="settings">
      {wallet && (
        <div className="ui-list">
          <GoRow icon={ShieldCheck} title="Check-up" value={check.list?.length || undefined} onClick={() => go("check-up")} />
          <GoRow icon={Users} title="Family" value={people.invited.length || undefined} onClick={() => go("family")} />
        </div>
      )}
      <Group title="Opening it">
        {platform.lockControls && <div className="mb-3 grid gap-3">{platform.lockControls}</div>}
        <div className="ui-list">
          {!platform.lockControls && (
            <>
              <EndRow title="Lock after">
                <select aria-label="Lock after" className="ui-field w-auto" value={settings.autoLockMinutes} onChange={(e) => setSettings({ ...settings, autoLockMinutes: Number(e.target.value) })}>
                  {locks.map((n) => <option key={n} value={n}>{minutesText(n)}</option>)}
                </select>
              </EndRow>
              <ToggleRow title="Lock when the computer sleeps" checked={settings.lockOnSleep} onChange={(v) => setSettings({ ...settings, lockOnSleep: v })} />
            </>
          )}
          <GoRow title="Open without the password" detail="A fingerprint, your face, or a PIN" onClick={() => go("settings/unlock")} />
          <GoRow title="Change my vault password" onClick={() => go("settings/password")} />
        </div>
      </Group>

      <Group>
        <div className="ui-list">
          <GoRow icon={FolderInput} title="Bring in passwords" onClick={() => go("transfer")} />
          <GoRow icon={FileUp} title="Save a backup" onClick={() => go("settings/backup")} />
          <GoRow icon={MonitorSmartphone} title="Devices" value={devices || undefined} onClick={() => go("devices")} />
          <GoRow icon={LifeBuoy} title="If I get locked out" value={helper === null ? undefined : helper || "Nobody yet"} onClick={() => go("settings/backin")} />
          <GoRow icon={Trash2} title="Recently deleted" value={deleted || undefined} onClick={() => go("trash")} />
        </div>
      </Group>

      <Group>
        <div className="ui-list">
          <GoRow icon={Palette} title="Look" value={wallet ? "Wallet" : "Quick list"} onClick={() => go("settings/look")} />
          <EndRow title="Clear what I copy after">
            <select aria-label="Clear what I copy after" className="ui-field w-auto" value={settings.clipboardSeconds} onChange={(e) => setSettings({ ...settings, clipboardSeconds: Number(e.target.value) })}>
              {clears.map((n) => <option key={n} value={n}>{secondsText(n)}</option>)}
            </select>
          </EndRow>
          {(platform.fillControls || platform.browserSyncControls) && <GoRow title="Filling and this browser" onClick={() => go("settings/filling")} />}
          <GoRow title="Passkey PIN" detail="Asked before a passkey is used" onClick={() => go("settings/passkeys")} />
          <GoRow title="More tools" detail="Make a password, send once, aliases, travel mode and more" onClick={() => go("settings/tools")} />
          <GoRow title="How your vault is protected" onClick={() => go("settings/about")} />
        </div>
        {platform.clipboardControls && <div className="pt-3">{platform.clipboardControls}</div>}
      </Group>
      {preview && <p className="ui-small px-1">Passwords is still a preview: nobody outside has checked it yet. Keep a backup of anything you can't lose.</p>}
    </Page>
  );
}

// ---- Look -------------------------------------------------------------------------------------

function LookPage() {
  const { look, setLook, people, toast } = useVault();
  const mine = people.vaults.find((v) => v.kind === "personal")?.id;
  const pick = (layout: Layout) => void setLook({ layout }).catch((e) => toast(errorText(e), "err"));
  return (
    <Page title="Look" parent="settings">
      <Group title="Your vault as" hint="Goes along to your other devices.">
        <div role="radiogroup" aria-label="Layout" className="grid grid-cols-2 gap-3" data-testid="layouts">
          <LayoutCard on={look.layout === "list"} title="Quick list" detail="Everything in one line each. Type, Enter, copied." onPick={() => pick("list")} drawing={<ListDrawing />} />
          <LayoutCard on={look.layout === "wallet"} title="Wallet" detail="What you use every day as tiles, your cards in a stack." onPick={() => pick("wallet")} drawing={<WalletDrawing />} />
        </div>
      </Group>
      <Group title="Icons" hint="Off, a site is a coloured letter, and nobody hears which sites you have.">
        <div className="ui-list">
          {mine && <VaultIconsToggle vaultId={mine} />}
        </div>
      </Group>
      <p className="ui-small px-1">Light, dark and colours follow Promptly's own settings.</p>
    </Page>
  );
}

function LayoutCard({ on, title, detail, drawing, onPick }: { on: boolean; title: string; detail: string; drawing: ReactNode; onPick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={on} aria-label={title} className="pw-pick" onClick={onPick}>
      <span className="pw-pick-draw" aria-hidden>{drawing}</span>
      <span className="font-medium">{title}</span>
      <span className="ui-small">{detail}</span>
    </button>
  );
}

// Whole names: Tailwind drops a class it can't read in the source.
const HUES = ["pw-dh1", "pw-dh2", "pw-dh3", "pw-dh1"];

const ListDrawing = () => (
  <svg viewBox="0 0 120 76">
    <rect x="10" y="8" width="42" height="8" rx="4" className="pw-d1" />
    {[24, 38, 52].map((y, i) => (
      <g key={y}>
        <rect x="10" y={y} width="9" height="9" rx="3" className={HUES[i]} />
        <rect x="23" y={y + 1} width={26 - i * 4} height="3" rx="1.5" className="pw-d2" />
        <rect x="23" y={y + 6} width={18 - i * 2} height="2.5" rx="1.2" className="pw-d1" />
      </g>
    ))}
    <rect x="60" y="8" width="50" height="60" rx="7" className="pw-d1" />
    <rect x="66" y="15" width="12" height="12" rx="4" className="pw-dh1" />
    <rect x="66" y="33" width="38" height="28" rx="5" className="pw-d0" />
  </svg>
);
const WalletDrawing = () => (
  <svg viewBox="0 0 120 76">
    {[0, 1, 2, 3, 4, 5].map((i) => <rect key={i} x={10 + (i % 3) * 20} y={10 + Math.floor(i / 3) * 21} width="14" height="14" rx="4.5" className={HUES[i % 3]} />)}
    {[0, 1].map((i) => <rect key={i} x={10 + i * 29} y="55" width="25" height="3" rx="1.5" className="pw-d2" />)}
    {[0, 1].map((i) => <rect key={i} x={10 + i * 29} y="63" width="25" height="3" rx="1.5" className="pw-d1" />)}
    <rect x="76" y="10" width="34" height="22" rx="5" className="pw-d2" />
    <rect x="76" y="19" width="34" height="22" rx="5" className="pw-d3" />
  </svg>
);

// ---- If I get locked out -----------------------------------------------------------------------

function BackInPage() {
  const { vault, go, toast } = useVault();
  const [rows, setRows] = useState<EmergencyOut[] | null>(null);
  const [sheet, setSheet] = useState(false);
  const [checking, setChecking] = useState(false);
  const [due, setDue] = useState(false);
  const load = useCallback(async () => {
    setRows(await vault.trustedList().catch(() => []));
    try {
      const s = await vault.api.request<{ kit_confirmed_at: string | null }>("GET", "/survival");
      setDue(recoveryDue(s.kit_confirmed_at, (await vault.store.getMeta<string>("recovery_checked")) ?? null));
    } catch {
      /* offline */
    }
  }, [vault]);
  useEffect(() => {
    void load();
  }, [load]);
  const mine = (rows ?? []).filter((r) => r.grantor_id === vault.userId && !["opened", "ended"].includes(r.state));
  const ready = mine.find((r) => r.state === "ready");
  return (
    <Page title="If I get locked out" parent="settings" sub="Nobody can look your vault password up, not even whoever runs this server. So set up a way back now.">
      {rows === null ? (
        <Spinner label="Looking…" />
      ) : (
        <>
          <div className="ui-list">
            <GoRow
              icon={Users}
              title={ready ? `${ready.grantee} can help you back in` : mine.length ? `${mine[0].grantee} hasn't said yes yet` : "Name a trusted person"}
              detail={ready ? "After 3 days' wait, and you choose a new password. They never see your vault" : mine.length ? "See what's still needed" : "Somebody who can let you back in, without ever seeing your vault"}
              onClick={() => go("family/trusted")}
            />
            <EndRow icon={LifeBuoy} title="Recovery sheet" detail="The key for a new device, with a line to write your vault password on">
              <Button onClick={() => setSheet(true)}>Print again</Button>
            </EndRow>
          </div>
          <Callout>
            <span className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-[12rem] flex-1">{due ? "It's been half a year. Do you still have the sheet, and still know your vault password?" : "Try it now and then: do you still have the sheet, and still know your vault password?"}</span>
              <Button kind={due ? "primary" : "plain"} onClick={() => setChecking(true)}>Check</Button>
            </span>
          </Callout>
          <details>
            <summary className="ui-small cursor-pointer px-1">When nothing else works</summary>
            <div className="px-1 pt-3" data-testid="reset"><Reset /></div>
          </details>
        </>
      )}
      {sheet && <SheetAgain onClose={() => setSheet(false)} />}
      {checking && (
        <PasswordSheet
          title="Do they still work?"
          label="I have the sheet, and this is it"
          onClose={() => setChecking(false)}
          onGo={async (pw) => {
            if (!(await vault.checkPassword(pw))) throw new Error("That vault password isn't right. If you've forgotten it, now's the time to sort that out: go to Change my vault password.");
            await vault.store.setMeta("recovery_checked", new Date().toISOString());
            setChecking(false);
            setDue(false);
            toast("Good. You're asked again in half a year");
          }}
        >
          <p>Find your sheet and see that you can still read it. Then type your vault password. It stays on this device.</p>
        </PasswordSheet>
      )}
    </Page>
  );
}

function Reset() {
  const { vault, platform } = useVault();
  return <ResetVault vault={vault} kind={platform.kind} baseUrl={platform.baseUrl} />;
}

/** The Secret Key comes on the screen, so it's asked for with the password. */
function SheetAgain({ onClose }: { onClose: () => void }) {
  const { vault } = useVault();
  const [ok, setOk] = useState(false);
  if (ok) return <KitGate again onDone={onClose} />;
  return (
    <PasswordSheet
      title="Your recovery sheet"
      label="Show it"
      onClose={onClose}
      onGo={async (pw) => {
        if (!(await vault.checkPassword(pw))) throw new Error("That vault password isn't right.");
        setOk(true);
      }}
    />
  );
}

// ---- What only some platforms have ---------------------------------------------------------------

function FillingPage() {
  const { platform } = useVault();
  return (
    <Page title="Filling and this browser" parent="settings">
      {!platform.fillControls && !platform.browserSyncControls && <Callout>Promptly for Windows and Android fill your passwords in for you. Those settings are there.</Callout>}
      {platform.fillControls && <Group title="Filling">{platform.fillControls}</Group>}
      {platform.browserSyncControls && <Group title="This browser">{platform.browserSyncControls}</Group>}
    </Page>
  );
}

function AboutPage() {
  const { vault, go, preview } = useVault();
  const [words, setWords] = useState<string[]>([]);
  useEffect(() => {
    void vault.myIdentityWords().then(setWords);
  }, [vault]);
  return (
    <Page title="How your vault is protected" parent="settings">
      <div className="grid gap-3">
        <p>Everything in it is locked on your own device before it goes anywhere. Your server keeps it, and can't read it. Neither can its admins, and no AI ever sees any of it.</p>
        <p>What the server does see: that you have a vault, how many things are in it, when they change, and who shares with whom.</p>
        {preview && <p>It's a preview: nobody outside has checked how it's built yet. Keep a backup of anything you can't lose.</p>}
      </div>
      <Group title="Your safety words" hint="When somebody shares with you for the first time, they read these on their screen and you read them on yours. The same words mean nobody is in between.">
        <p data-testid="my-words" className="pw-words">{words.join(" ")}</p>
      </Group>
      <div className="ui-list">
        <GoRow title="Keys" detail="A new Secret Key, or a stronger lock" onClick={() => go("settings/keys")} />
      </div>
    </Page>
  );
}

function ToolsPage() {
  const { go } = useVault();
  return (
    <Page title="More tools" parent="settings">
      <div className="ui-list">
        {TOOLS.map((t) => <GoRow key={t.id} icon={t.icon} title={t.label} detail={t.detail} onClick={() => go(t.route)} />)}
      </div>
    </Page>
  );
}

// ---- Make a password ------------------------------------------------------------------------------

type Kind = "password" | "passphrase" | "pin" | "username";

function GeneratorPage() {
  const { copy } = useVault();
  const [mode, setMode] = useState<Kind>("password");
  const [opts, setOpts] = useState(DEFAULT_PASSWORD);
  const [phrase, setPhrase] = useState(DEFAULT_PASSPHRASE);
  const [pinLen, setPinLen] = useState(6);
  const [userStyle, setUserStyle] = useState<"words" | "random">("words");
  const [email, setEmail] = useState("");
  const [tag, setTag] = useState("");
  const [value, setValue] = useState("");
  const [turn, setTurn] = useState(0);

  const regenerate = useCallback(() => {
    setTurn((n) => n + 1);
    try {
      if (mode === "password") setValue(generatePassword(opts));
      else if (mode === "passphrase") setValue(generatePassphrase(phrase));
      else if (mode === "pin") setValue(generatePin(pinLen));
      else setValue(email && tag ? plusAddress(email, tag) : generateUsername(userStyle));
    } catch (e) {
      setValue(errorText(e));
    }
  }, [mode, opts, phrase, pinLen, userStyle, email, tag]);
  useEffect(regenerate, [regenerate]);

  return (
    <Page title="Make a password" parent="settings/tools">
      <Segmented<Kind> label="What to make" className="w-full" value={mode} onChange={setMode} options={[{ value: "password", label: "Random" }, { value: "passphrase", label: "Words" }, { value: "pin", label: "PIN" }, { value: "username", label: "Name" }]} />
      <div className="grid gap-3">
        <div className="pw-lines">
          <div className="pw-line">
            <code data-testid="generated" className="min-w-0 flex-1 break-all py-2 text-[17px]"><SecretText key={value} text={value} /></code>
            <button type="button" className="ui-ib ui-reach" aria-label="Another one" onClick={regenerate}><RefreshCw key={turn} className="pw-turn h-[18px] w-[18px]" /></button>
            <CopyButton label="it" onCopy={() => copy(value, mode === "username" ? "Name" : mode === "pin" ? "PIN" : "Password", mode !== "username")} />
          </div>
        </div>
        {mode !== "username" && <StrengthMeter password={value} />}
      </div>
      {mode === "password" && (
        <div className="grid gap-4">
          <Slide label={`${opts.length} characters`} min={8} max={64} value={opts.length} onChange={(length) => setOpts({ ...opts, length })} />
          <div className="ui-list">
            {([["lower", "Small letters"], ["upper", "Capital letters"], ["digits", "Numbers"], ["symbols", "Signs"], ["avoidAmbiguous", "Leave out look-alikes (O and 0, l and 1)"]] as const).map(([k, label]) => (
              <ToggleRow key={k} title={label} checked={opts[k]} onChange={(v) => setOpts({ ...opts, [k]: v })} />
            ))}
          </div>
        </div>
      )}
      {mode === "passphrase" && (
        <div className="grid gap-4">
          <Slide label={`${phrase.words} words`} min={3} max={12} value={phrase.words} onChange={(words) => setPhrase({ ...phrase, words })} />
          <Label text="Between words"><input className={inputClass} maxLength={3} value={phrase.separator} onChange={(e) => setPhrase({ ...phrase, separator: e.target.value })} /></Label>
          <div className="ui-list">
            <ToggleRow title="Capital at the start" checked={phrase.capitalize} onChange={(v) => setPhrase({ ...phrase, capitalize: v })} />
            <ToggleRow title="Add a number" checked={phrase.includeNumber} onChange={(v) => setPhrase({ ...phrase, includeNumber: v })} />
          </div>
        </div>
      )}
      {mode === "pin" && <Slide label={`${pinLen} digits`} min={4} max={12} value={pinLen} onChange={setPinLen} />}
      {mode === "username" && (
        <div className="grid gap-4">
          <Segmented label="Made of" value={userStyle} onChange={setUserStyle} options={[{ value: "words", label: "Words" }, { value: "random", label: "Letters" }]} />
          <Group title="Or your own address with a tag" hint="Its mail lands in your inbox, and shows you who passed it on. Your email provider has to support it.">
            <div className="grid gap-3">
              <Label text="Your email"><input className={inputClass} type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Label>
              <Label text="This site"><input className={inputClass} value={tag} onChange={(e) => setTag(e.target.value)} /></Label>
              {email && tag && <PlusRule address={plusAddress(email, tag)} />}
            </div>
          </Group>
        </div>
      )}
    </Page>
  );
}

function Slide({ label, min, max, value, onChange }: { label: string; min: number; max: number; value: number; onChange: (n: number) => void }) {
  return (
    <Label text={label}>
      <input type="range" className="h-11 w-full accent-[var(--accent)]" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </Label>
  );
}

/** Mail sent to this address files itself under its own label, as it arrives. */
function PlusRule({ address }: { address: string }) {
  const { vault, toast } = useVault();
  return (
    <Button
      className="w-fit"
      onClick={async () => {
        try {
          const r = await vault.api.request<{ label: string }>("POST", "/mail/plus-rule", { address });
          toast(`Mail to this address will be labelled ${r.label}`);
        } catch (e) {
          toast(errorText(e), "err");
        }
      }}
    >
      Label its mail in Promptly Mail
    </Button>
  );
}

// ---- Recently deleted --------------------------------------------------------------------------------

function TrashPage() {
  const { vault, version, bump, toast } = useVault();
  const items = useMemo(() => {
    void version;
    return vault.trash();
  }, [vault, version]);
  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      vault.sync().catch(() => undefined);
      bump();
      toast(done);
    } catch (e) {
      toast(errorText(e), "err");
    }
  };
  const forever = async (item: Item) => {
    if (!(await confirm({ title: `Delete ${item.body.title} for good?`, message: "Nobody can bring it back after this.", confirmLabel: "Delete for good", danger: true }))) return;
    await act(() => vault.purgeItem(item.id), "Deleted for good");
  };
  return (
    <Page title="Recently deleted" parent="settings">
      {items.length === 0 ? (
        <Callout>Nothing here. What you delete stays for 30 days.</Callout>
      ) : (
        <>
          <ul className="pw-lines">
            {items.map((i) => (
              <li key={i.id} className="pw-line">
                <Tile item={i} />
                <span className="pw-line-words pl-3"><span className="truncate font-medium">{i.body.title}</span><span className="pw-line-label truncate">Deleted {dayText(i.updatedAt)}</span></span>
                <Button onClick={() => void act(() => vault.restoreItem(i.id), `${i.body.title} is back`)}>Put back</Button>
                <button type="button" className="ui-ib ui-reach" aria-label={`Delete ${i.body.title} for good`} onClick={() => void forever(i)}><Trash2 className="h-[18px] w-[18px]" /></button>
              </li>
            ))}
          </ul>
          <p className="ui-small px-1">Each one goes for good 30 days after you deleted it.</p>
        </>
      )}
    </Page>
  );
}

// ---- Devices -----------------------------------------------------------------------------------------

const KIND: Record<string, string> = { windows: "Promptly for Windows", android: "Promptly for Android", chromium: "Browser", firefox: "Firefox", web: "Web browser" };

function DevicesPage() {
  const { vault, toast, platform } = useVault();
  const [devices, setDevices] = useState<DeviceOut[] | null>(null);
  const [requests, setRequests] = useState<DeviceRequestOut[]>([]);
  const [approving, setApproving] = useState<DeviceRequestOut | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const [d, r] = await Promise.all([vault.api.devices(), vault.api.deviceRequests()]);
      setDevices(d);
      setRequests(r);
    } catch (e) {
      setError(errorText(e));
    }
  }, [vault]);
  useEffect(() => {
    void load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);
  const remove = async (d: DeviceOut) => {
    if (!(await confirm({ title: `Remove ${d.name}?`, message: "It stops getting anything new. What's already on it stays there, locked with your vault password. If it's lost or stolen, change your vault password too.", confirmLabel: "Remove", danger: true }))) return;
    try {
      await vault.api.revokeDevice(d.id);
      toast(`${d.name} removed`);
    } catch (e) {
      toast(errorText(e), "err");
    }
    void load();
  };
  /** The square carries the request and the new device's key, so what we say yes to is what's on that screen. */
  const fromQr = async (text: string | null) => {
    if (!text) return;
    const m = /^pwdev:([0-9a-f-]{36}):([A-Za-z0-9_-]+)$/.exec(text.trim());
    if (!m) return setError("That isn't a square from a new device.");
    const found = (await vault.api.deviceRequests()).find((r) => r.id === m[1]);
    if (!found) return setError("That request has gone, or it's for another account.");
    if (found.device_pub !== m[2]) return setError("The server's copy of that request isn't what's on the screen you scanned. Don't say yes to it.");
    setError("");
    setApproving(found);
  };
  return (
    <Page title="Devices" parent="settings" sub="A new phone or computer only needs your vault password.">
      {error && <Callout kind="danger">{error}</Callout>}
      {requests.map((r) => (
        <Callout key={r.id} kind="warn">
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span><strong className="font-semibold">{r.name}</strong> wants to join your vault.</span>
            <Button onClick={() => setApproving(r)}>Look</Button>
          </span>
        </Callout>
      ))}
      {devices === null ? (
        !error && <Spinner label="Looking…" />
      ) : devices.length > 0 ? (
        <ul className="ui-list">
          {devices.map((d) => (
            <li key={d.id}>
              <EndRow icon={MonitorSmartphone} title={<>{d.name}{d.current ? <span className="ui-small font-normal"> This one</span> : ""}</>} detail={`${KIND[d.platform] ?? d.platform}${d.last_seen_at ? `, last seen ${dayText(d.last_seen_at)}` : ""}`}>
                <Button kind="ghost" aria-label={`Remove ${d.name}`} onClick={() => void remove(d)}>Remove</Button>
              </EndRow>
            </li>
          ))}
        </ul>
      ) : (
        <Callout>Promptly for Windows and Android show here once they're connected. This browser doesn't need adding.</Callout>
      )}
      <p className="ui-small px-1">
        Get Promptly for Windows and Android on <a className="underline" href={`${platform.baseUrl}/apps/install`} target="_blank" rel="noopener noreferrer">your server's Install page</a>. They fill your passwords in for you.
      </p>
      <Group title="New devices">
        <JoinPanel />
      </Group>
      <details>
        <summary className="ui-small cursor-pointer px-1">A new device shows a square</summary>
        <div className="flex flex-wrap gap-2 px-1 pt-3">
          <Button onClick={() => void scanQrFromCamera().then(fromQr)}>Scan it</Button>
          <label className="ui-btn cursor-pointer" data-variant="secondary">
            From a picture
            <input type="file" accept="image/*" aria-label="New device's QR image" className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; if (f) await fromQr(await decodeQrFile(f)); }} />
          </label>
        </div>
      </details>
      {approving && (
        <ApproveDevice
          request={approving}
          onDone={() => {
            setApproving(null);
            void load();
          }}
        />
      )}
    </Page>
  );
}

// ---- What happened -----------------------------------------------------------------------------------------

const EVENT_TEXT: Record<string, string> = {
  vault_created: "Vault made",
  unlocked: "Opened",
  unlock_locked_out: "Too many wrong tries, so opening was paused",
  master_password_changed: "Vault password changed",
  vault_reset: "Vault started again, empty",
  device_added: "Device added",
  device_removed: "Device removed",
  device_approved: "New device let in",
  device_denied: "New device refused",
  join_password_on: "New devices can join with the vault password",
  join_password_off: "New devices need a yes from another one, or the sheet",
  join_password_locked: "Too many wrong passwords from a new device, so that's locked",
  join_password_unlocked: "Adding devices with the password unlocked again",
  joined_with_password: "New device joined with the vault password",
  vault_shared_created: "Something shared",
  vault_deleted: "Shared vault deleted",
  vault_left: "Left a shared vault",
  vault_member_added: "Somebody can use something you shared",
  vault_invited: "Somebody shared with you",
  vault_role_changed: "What somebody can do changed",
  vault_key_rotated: "Shared vault got a new key",
  vault_removed: "Taken off something shared",
  vault_member_removed: "Somebody taken off something you shared",
  items_moved: "Moved to other people, or back",
  send_created: "Sent something once",
  emergency_invited: "Asked somebody to be your trusted person",
  emergency_accepted: "Your trusted person said yes",
  emergency_ended: "A trusted person ended",
  backin_asked: "Somebody asked for help getting back in",
  backin_stopped: "Getting back in was stopped",
  backin_refused: "Your trusted person said no",
  backin_given: "Your trusted person let you back in",
  backin_done: "New vault password chosen, with your trusted person's help",
  exported: "Backup or copy saved",
};

function ActivityPage() {
  const { vault } = useVault();
  const [rows, setRows] = useState<ActivityOut[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    vault.api.activity().then(setRows).catch((e) => setError(errorText(e)));
  }, [vault]);
  return (
    <Page title="What happened" parent="settings/tools" sub="It never says which logins.">
      {error && <Callout kind="danger">{error}</Callout>}
      {!rows && !error && <Spinner label="Looking…" />}
      {rows && (
        <ul className="ui-list">
          {rows.map((r, i) => (
            <li key={i} className="ui-row">
              <span className="min-w-0 flex-1">{EVENT_TEXT[r.event] ?? r.event.replace(/_/g, " ")}</span>
              <time className="ui-row-right" dateTime={r.at}>{new Date(r.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

function ApproveDevice({ request, onDone }: { request: DeviceRequestOut; onDone: () => void }) {
  const { vault, toast } = useVault();
  const [words, setWords] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    vault.beginApproval(request.id, request.device_pub).then((r) => setWords(r.words)).catch((e) => setError(errorText(e)));
  }, [vault, request]);
  const answer = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      toast(done);
      onDone();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Modal title={`Let ${request.name} in?`} onClose={onDone}>
      <div className="grid gap-4">
        <p>Only if you're setting up {request.name} right now, and it shows the code <span className="font-mono">{request.code}</span> and these words:</p>
        {words ? <p data-testid="safety-words" className="pw-words">{words.join(" ")}</p> : !error && <Spinner label="Getting ready…" />}
        {error && <Callout kind="danger">{error}</Callout>}
        <div className="grid gap-2">
          <Button kind="primary" block busy={busy} disabled={!words} onClick={() => void answer(() => vault.finishApproval(request.id, request.device_pub), `${request.name} is in`)}>They're the same, let it in</Button>
          <Button kind="danger" block disabled={busy} onClick={() => void answer(() => vault.api.deviceRequestDeny(request.id), "Refused")}>That's not me, refuse</Button>
        </div>
      </div>
    </Modal>
  );
}
