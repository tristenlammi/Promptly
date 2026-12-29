// Bringing passwords in, and saving a backup. Files are read and made here, on this device. They
// are never uploaded.
import { FileUp, QrCode } from "lucide-react";
import { useRef, useState } from "react";

import { encryptedExport, plainCsvExport, plainJsonExport } from "../core/exporter";
import { AFTER_IMPORT, dedupe, type Imported, importFile, type ImportResult, NeedsPasswordError } from "../core/importers";
import { newBody } from "../core/model";
import { Button, Callout, downloadBlob, errorText, inputClass, Label, Modal, Spinner, useVault } from "./kit";
import { NewPasswordFields, useNewPassword } from "./NewPassword";
import { GoRow, Group, Page } from "./Page";
import { DrawnTick } from "./parts";
import { decodeQrFile, scanQrFromCamera } from "./qr";

type Source = { id: string; name: string; steps: string[]; note?: string };
const SOURCES: Source[] = [
  { id: "google", name: "Google or Chrome", steps: ["Open passwords.google.com, or Google Password Manager in Chrome", "Choose Settings, then Export passwords", "Choose the file it saved"], note: "Edge, Brave and Opera have the same under their password settings." },
  { id: "1password", name: "1Password", steps: ["Open 1Password on a computer", "Choose File, Export, and your account", "Pick 1PUX, so notes and files come along", "Choose the file it saved"] },
  { id: "bitwarden", name: "Bitwarden", steps: ["Open Bitwarden, then Tools, Export vault", "Pick .json, or .json with a password", "Choose the file it saved"] },
  { id: "apple", name: "Apple Passwords", steps: ["Open Passwords on a Mac", "Choose File, Export All Passwords", "Choose the file it saved"], note: "An iPhone can export them too: Settings, Apps, Safari, Export." },
  { id: "proton", name: "Proton Pass", steps: ["Open Proton Pass, then Settings, Export", "Pick ZIP without PGP", "Choose the file it saved"] },
  { id: "firefox", name: "Firefox", steps: ["Open Passwords from Firefox's menu", "Choose the three dots, then Export passwords", "Choose the file it saved"] },
];

export function TransferScreen() {
  const { vault, bump, go } = useVault();
  const [from, setFrom] = useState<Source | "other" | null>(null);
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [password, setPassword] = useState("");
  const [needPw, setNeedPw] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [fresh, setFresh] = useState<Imported[]>([]);
  const [dupes, setDupes] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [done, setDone] = useState<{ count: number; more: string } | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const read = async (f: { name: string; bytes: Uint8Array }, pw?: string) => {
    const asked = needPw;
    setError("");
    setNeedPw("");
    setBusy("Reading…");
    await new Promise((r) => setTimeout(r, 20));
    try {
      const r = await importFile(f.name, f.bytes, pw);
      const { fresh: fr, duplicates } = dedupe(r.items, vault.allItems({ includeDeleted: false }).map((i) => i.body));
      setResult(r);
      setFresh(fr);
      setDupes(duplicates);
    } catch (e) {
      if (e instanceof NeedsPasswordError) setNeedPw(e.format);
      else {
        setError(errorText(e));
        // Most likely mistyped: the same file, once more.
        if (pw) setNeedPw(asked);
      }
    } finally {
      setBusy("");
    }
  };

  const choose = async (f: File | undefined) => {
    if (!f) return;
    setResult(null);
    const loaded = { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) };
    setFile(loaded);
    await read(loaded);
  };

  /** A transfer square from Google Authenticator, from a picture of it or the camera. */
  const fromQr = async (text: string | null) => {
    if (!text) return setError("No square found there.");
    if (!text.startsWith("otpauth-migration://") && !text.startsWith("otpauth://")) return setError("That square isn't from an app with one-time codes.");
    setResult(null);
    const loaded = { name: "authenticator-transfer.txt", bytes: new TextEncoder().encode(text) };
    setFile(loaded);
    await read(loaded);
  };

  const commit = async () => {
    setBusy("Encrypting and saving…");
    await new Promise((r) => setTimeout(r, 20));
    try {
      const vid = await vault.personalVaultId();
      const folders = new Map(vault.allItems({ includeSystem: true }).filter((i) => i.body.kind === "folder").map((i) => [i.body.title, i.id]));
      for (const name of new Set(fresh.map((i) => i.folder).filter((x): x is string => !!x))) {
        if (!folders.has(name)) folders.set(name, (await vault.saveNew(vid, newBody("folder", name))).id);
      }
      // One change at the end, not one per item (see VaultClient.quietly).
      await vault.quietly(async () => {
        for (let i = 0; i < fresh.length; i++) {
          const it = fresh[i];
          await vault.saveNew(vid, { ...it.body, folderId: it.folder ? folders.get(it.folder) : it.body.folderId ?? null });
          if (i % 25 === 0) setBusy(`Saved ${i + 1} of ${fresh.length}…`);
        }
      });
      await vault.sync();
      bump();
      setDone({ count: fresh.length, more: AFTER_IMPORT[result?.format ?? ""] ?? "" });
      setResult(null);
      setFile(null);
      setPassword("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };

  const clear = () => {
    setResult(null);
    setFile(null);
    setNeedPw("");
    setError("");
  };
  const wordless = fresh.filter((i) => i.body.kind === "note").length;

  if (done) {
    return (
      <Page title="Bring in passwords" parent="settings">
        <div className="pw-big">
          <DrawnTick />
          <h3 data-testid="import-done">{done.count === 1 ? "One is in" : `All ${done.count} are in`}</h3>
          <p className="max-w-[420px] text-[var(--text-muted)]">Now delete the file you exported, and empty the bin. Anyone who finds it could read them all.</p>
          {done.more && <p className="max-w-[420px] text-[var(--text-muted)]">{done.more}</p>}
        </div>
        <div className="mx-auto grid w-full max-w-[320px] gap-2">
          <Button kind="primary" block onClick={() => go("all")}>Show my vault</Button>
          <Button kind="ghost" block onClick={() => go("check-up")}>See which ones to change</Button>
        </div>
      </Page>
    );
  }
  return (
    <Page title="Bring in passwords" parent="settings" sub="They're read on this device and locked before they go anywhere.">
      <input ref={picker} aria-label="Choose a file to import" type="file" className="sr-only" tabIndex={-1} onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
      {busy && <Spinner label={busy} />}
      {error && <Callout kind="danger">{error}</Callout>}
      {needPw && file && !busy && (
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void read(file, password);
          }}
        >
          <Label text={`This ${needPw} file has a password`}>
            <input className={inputClass} type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </Label>
          <Button kind="primary" type="submit" block disabled={!password}>Open it</Button>
        </form>
      )}
      {result && !busy ? (
        <>
          <div className="grid gap-1.5">
            <h2 className="text-[19px] font-semibold" data-testid="import-summary">{fresh.length ? `${fresh.length} ${fresh.length === 1 ? "is" : "are"} new` : "Nothing new in there"}</h2>
            <p className="text-[var(--text-muted)]">
              From {result.format}.{dupes ? ` ${dupes} ${dupes === 1 ? "is" : "are"} here already and ${dupes === 1 ? "gets" : "get"} left alone.` : ""}{wordless ? ` ${wordless} ${wordless === 1 ? "comes" : "come"} in as ${wordless === 1 ? "a note" : "notes"}.` : ""}
            </p>
          </div>
          {result.warnings.length > 0 && (
            <Callout kind="warn">
              <ul className="list-disc pl-4">{result.warnings.slice(0, 20).map((w, i) => <li key={i}>{w}</li>)}</ul>
              {result.warnings.length > 20 && <p>And {result.warnings.length - 20} more.</p>}
            </Callout>
          )}
          {fresh.length > 0 && (
            <ul className="ui-list promptly-scroll max-h-72 overflow-auto">
              {fresh.slice(0, 200).map((it, i) => (
                <li key={i} className="ui-row"><span className="ui-row-title min-w-0 flex-1 truncate">{it.body.title}</span><span className="ui-row-right max-w-[50%] truncate">{it.body.username}</span></li>
              ))}
            </ul>
          )}
          <div className="grid gap-2">
            {fresh.length > 0 && <Button kind="primary" block onClick={() => void commit()}>Bring {fresh.length === 1 ? "it" : "them"} in</Button>}
            <Button kind="ghost" block onClick={clear}>{fresh.length ? "Not now" : "Back"}</Button>
          </div>
        </>
      ) : from ? (
        <>
          <Group title={from === "other" ? "Another file" : from.name}>
            {from === "other" ? (
              <p>LastPass, Dashlane, KeePass, Aegis, 2FAS, a Promptly backup, a Credential Exchange file, or any table saved as CSV. Export it there, then choose the file here.</p>
            ) : (
              <>
                <ol className="pw-steps">{from.steps.map((x) => <li key={x}>{x}</li>)}</ol>
                {from.note && <p className="ui-small pt-3">{from.note}</p>}
              </>
            )}
          </Group>
          <div className="grid gap-2">
            <Button kind="primary" block disabled={!!busy} onClick={() => picker.current?.click()}><FileUp className="h-4 w-4" /> Choose the file</Button>
            <Button kind="ghost" block onClick={() => { setFrom(null); clear(); }}>Somewhere else</Button>
          </div>
        </>
      ) : (
        <>
          <Group title="Where are they now?">
            <div className="ui-list">
              {SOURCES.map((x) => <GoRow key={x.id} title={x.name} onClick={() => setFrom(x)} />)}
              <GoRow title="Another file" detail="LastPass, Dashlane, KeePass, a Promptly backup, any CSV" onClick={() => setFrom("other")} />
            </div>
          </Group>
          <Group title="One-time codes from Google Authenticator" hint="In that app: Transfer accounts, Export. It shows a square.">
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void scanQrFromCamera().then((t) => (t ? fromQr(t) : undefined))}><QrCode className="h-4 w-4" /> Scan it</Button>
              <label className="ui-btn cursor-pointer" data-variant="secondary">
                From a picture
                <input aria-label="From a QR image" type="file" accept="image/*" className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; if (f) await fromQr(await decodeQrFile(f)); }} />
              </label>
            </div>
          </Group>
        </>
      )}
    </Page>
  );
}

/** One locked file with everything in it, or the same in the clear for moving away. */
export function ExportPage() {
  const { vault, platform, toast } = useVault();
  const fields = useNewPassword();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [plainOpen, setPlainOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [master, setMaster] = useState("");
  const stamp = () => new Date().toISOString().slice(0, 10);
  /** Someone at an unlocked device shouldn't be able to walk off with everything. */
  const confirmMaster = async () => {
    if (await vault.checkPassword(master)) return true;
    setError("That vault password isn't right.");
    return false;
  };

  const encrypted = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const problem = await fields.check();
    if (problem) return setError(problem);
    setBusy(true);
    await new Promise((r) => setTimeout(r, 20));
    try {
      if (!(await confirmMaster())) return;
      downloadBlob(await encryptedExport(vault.exportable(), fields.password), `promptly-vault-backup-${stamp()}.json`, "application/json");
      platform.api.noteExport().catch(() => undefined);
      fields.clear();
      setMaster("");
      toast("Saved. Keep it somewhere else than this device");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const plain = async (kind: "csv" | "json") => {
    setError("");
    if (!(await confirmMaster())) return;
    const items = vault.exportable();
    if (kind === "csv") downloadBlob(plainCsvExport(items), `promptly-vault-${stamp()}.csv`, "text/csv");
    else downloadBlob(plainJsonExport(items), `promptly-vault-${stamp()}.json`, "application/json");
    platform.api.noteExport().catch(() => undefined);
    setPlainOpen(false);
    setTyped("");
  };

  return (
    <Page title="Save a backup" parent="settings" sub="One locked file with everything in it. It opens with a password you choose now, even if this server is gone.">
      <form onSubmit={encrypted} className="grid gap-4" data-testid="backup">
        <Label text="Your vault password">
          <input className={inputClass} type="password" autoComplete="current-password" value={master} onChange={(e) => setMaster(e.target.value)} />
        </Label>
        <NewPasswordFields fields={fields} label="A password for this file" />
        {error && !plainOpen && <Callout kind="danger">{error}</Callout>}
        <Button kind="primary" type="submit" block busy={busy} disabled={!master || !fields.password || !fields.again}>Save the file</Button>
      </form>
      <p className="ui-small">To open it again: Bring in passwords, Another file. Things shared with you to fill only aren't in it.</p>
      <details>
        <summary className="ui-small cursor-pointer">Moving to another app</summary>
        <div className="grid gap-3 pt-3">
          <p>Other apps can't read the locked file. This makes one anybody can read, with all your passwords in it.</p>
          <Button className="w-fit" onClick={() => { setError(""); setPlainOpen(true); }}>Save without a lock…</Button>
        </div>
      </details>
      {plainOpen && (
        <Modal title="Save without a lock?" onClose={() => setPlainOpen(false)}>
          <div className="grid gap-4">
            <Callout kind="danger">Anyone who gets this file can read all your passwords. Delete it as soon as you're done, and empty the bin.</Callout>
            <Label text="Your vault password">
              <input className={inputClass} type="password" autoComplete="current-password" value={master} onChange={(e) => setMaster(e.target.value)} />
            </Label>
            <Label text="Type EXPORT to go on"><input className={inputClass} value={typed} onChange={(e) => setTyped(e.target.value)} /></Label>
            {error && <Callout kind="danger">{error}</Callout>}
            <div className="grid gap-2">
              <Button kind="danger" block disabled={typed !== "EXPORT" || !master} onClick={() => void plain("csv")}>Only logins, as CSV</Button>
              <Button kind="danger" block disabled={typed !== "EXPORT" || !master} onClick={() => void plain("json")}>Everything, as JSON</Button>
            </div>
          </div>
        </Modal>
      )}
    </Page>
  );
}
