// The parts of the vault that lean on the rest of Promptly: what could lose it, security emails,
// documents from Files, folders, site icons and the recovery sheet.
import { useEffect, useMemo, useState } from "react";

import { confirm } from "../../components/shared/ConfirmDialog";
import { type MenuItem, MenuButton } from "../../components/shared/Menu";
import { ToggleRow } from "../../components/shared/Toggle";
import { downloadAttachment, uploadAttachment } from "../core/attachments";
import { equalBytes } from "../core/bytes";
import { clockDriftText, type SecurityAlert, securityAlerts, type SecurityEvent } from "../core/connections";
import { encodeSecretKey } from "../core/keys";
import { type Item, newBody } from "../core/model";
import { Button, Callout, errorText, inputClass, Label, Modal, Spinner, useVault } from "./kit";
import { Notice } from "./notices";
import { SheetSteps } from "./Onboarding";
import { Tile } from "./parts";

const UNREACHABLE_WARN_DAYS = 3;
const BACKUP_WARN_DAYS = 8;

type SurvivalOut = { is_admin: boolean; kit_confirmed: boolean; kit_confirmed_at: string | null; offsite_configured: boolean; last_backup_at: string | null; backup_age_days: number | null };

/** What could lose you this vault, in plain words, with the fix beside it. */
export function SurvivalPanel() {
  const { vault, go } = useVault();
  const [data, setData] = useState<SurvivalOut | null>(null);
  const [lastSync, setLastSync] = useState<number | null>(null);
  useEffect(() => {
    void vault.api.request<SurvivalOut>("GET", "/survival").then(setData).catch(() => undefined);
    void vault.store.getMeta<number>("last_sync").then((v) => setLastSync(v ?? null));
  }, [vault]);

  const items: { key: string; kind: "warn" | "danger"; text: string; action?: { label: string; run: () => void } }[] = [];
  if (data && !data.kit_confirmed) items.push({ key: "kit", kind: "warn", text: "You haven't saved your recovery sheet yet. A new device may ask for the key on it.", action: { label: "Save it", run: () => go("settings/backin") } });
  if (data && !data.offsite_configured) {
    items.push({
      key: "offsite",
      kind: "warn",
      text: data.is_admin ? "This server keeps no backup anywhere else. If its disk fails, your vault goes with it, unless a device still has its copy." : "This server keeps no backup anywhere else. Keep one of your own.",
      action: { label: "Save a backup", run: () => go("settings/backup") },
    });
  }
  if (data && (data.backup_age_days === null || data.backup_age_days > BACKUP_WARN_DAYS)) {
    items.push({ key: "backup", kind: "warn", text: data.backup_age_days === null ? "This server hasn't made a backup yet." : `The last backup on this server was ${data.backup_age_days} days ago.` });
  }
  const unreachable = lastSync ? Math.floor((Date.now() - lastSync) / 86_400_000) : 0;
  if (unreachable >= UNREACHABLE_WARN_DAYS) items.push({ key: "unreachable", kind: "warn", text: `This device hasn't reached your server for ${unreachable} days. It works from its own copy, but what you change here isn't kept anywhere else yet.` });
  if (!items.length) return null;
  return (
    <section data-testid="survival">
      <h2 className="pw-h3">Keeping your vault</h2>
      <div className="-mx-4 grid gap-0">
        {items.map((i) => (
          <Notice key={i.key} kind={i.kind} action={i.action}>{i.text}</Notice>
        ))}
      </div>
    </section>
  );
}

/** "Instagram says your password changed. Was that you?" Matched here, against the vault. */
export function MailAlerts({ onChange }: { onChange: (item: Item) => void }) {
  const { vault, version, go } = useVault();
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [dismissed, setDismissed] = useState<string[]>([]);
  useEffect(() => {
    void vault.api.request<SecurityEvent[]>("GET", "/mail/security-events").then(setEvents).catch(() => undefined);
    void vault.store.getMeta<string[]>("alerts_dismissed").then((v) => setDismissed(v ?? []));
  }, [vault]);
  const alerts = useMemo<SecurityAlert[]>(() => {
    void version;
    return securityAlerts(events, vault.allItems()).filter((a) => !dismissed.includes(a.event.id));
  }, [events, vault, version, dismissed]);
  if (!alerts.length) return null;
  const dismiss = async (id: string) => {
    const next = [...dismissed, id];
    setDismissed(next);
    await vault.store.setMeta("alerts_dismissed", next.slice(-200));
  };
  return (
    <section data-testid="mail-alerts" className="grid gap-3">
      <h2 className="pw-h3 !pb-0">From your email</h2>
      {alerts.map((a) => (
        <Callout key={a.event.id} kind="warn">
          <button type="button" className="mb-2 flex w-full items-center gap-3 text-left" onClick={() => go(`item/${a.item.id}`)}>
            <Tile item={a.item} />
            <span className="min-w-0 flex-1"><span className="block font-medium">{a.text}</span><span className="ui-small block">{new Date(a.event.at).toLocaleString()}, {a.event.subject}</span></span>
          </button>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void dismiss(a.event.id)}>That was me</Button>
            <Button kind="danger" onClick={() => onChange(a.item)}>Not me, change the password</Button>
          </div>
        </Callout>
      ))}
    </section>
  );
}

type DriveFile = { id: string; name: string; size_bytes: number; mime_type: string };

/** Move a scan from Files into the vault, then offer to bin the unencrypted original. */
export function FromFiles({ item, onClose }: { item: Item; onClose: () => void }) {
  const { vault, platform, bump, toast } = useVault();
  const [q, setQ] = useState("");
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [moved, setMoved] = useState<DriveFile | null>(null);
  const [remind, setRemind] = useState("");
  const [reminded, setReminded] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      void vault.api.request<DriveFile[]>("GET", `/drive/files?q=${encodeURIComponent(q)}`).then(setFiles).catch((e) => setError(errorText(e)));
    }, 200);
    return () => clearTimeout(t);
  }, [vault, q]);

  const take = async (f: DriveFile) => {
    setError("");
    setBusy(`Encrypting ${f.name}…`);
    try {
      const raw = await vault.api.request<ArrayBuffer>("GET", `/drive/files/${f.id}/content`);
      const blob = new Blob([raw], { type: f.mime_type });
      await vault.sync();
      const ref = await uploadAttachment(platform.api, item.vaultId, item.id, { name: f.name, type: f.mime_type, size: blob.size, slice: (a, b) => blob.slice(a, b) });
      const fresh = vault.get(item.id)!;
      await vault.update(item.id, { ...fresh.body, attachments: [...(fresh.body.attachments ?? []), ref] });
      await vault.sync();
      bump();
      // The next step offers to delete the original, so make sure this copy really opens first.
      const back = await downloadAttachment(platform.api, item.vaultId, item.id, ref);
      if (!equalBytes(back, new Uint8Array(raw))) throw new Error("The copy in your vault didn't read back the same, so the original's still the one to keep.");
      setMoved(f);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };

  if (moved) {
    return (
      <Modal title="It's in the vault" onClose={onClose}>
        <div className="grid gap-4">
          <p>{moved.name} is locked in here now. The original is still in Files, where your server can read it.</p>
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Label text="Remind me in Calendar on" hint={'Your server can read Calendar, so it only says "Document expires soon".'}>
                <input className={inputClass} type="date" value={remind} onChange={(e) => { setRemind(e.target.value); setReminded(false); }} />
              </Label>
            </div>
            {remind && (
              <Button
                className="mb-[26px]"
                disabled={reminded}
                onClick={async () => {
                  try {
                    await vault.api.request("POST", "/reminder", { on: remind });
                    setReminded(true);
                  } catch (e) {
                    setError(errorText(e));
                  }
                }}
              >
                {reminded ? "Added" : "Add it"}
              </Button>
            )}
          </div>
          {error && <Callout kind="danger">{error}</Callout>}
          <div className="grid gap-2">
            <Button
              kind="primary"
              block
              onClick={async () => {
                try {
                  await vault.api.request("POST", `/drive/files/${moved.id}/trash`);
                  toast("Moved to the Trash of Files");
                  onClose();
                } catch (e) {
                  setError(errorText(e));
                }
              }}
            >
              Move the original to Trash
            </Button>
            <Button kind="ghost" block onClick={onClose}>Keep it there too</Button>
          </div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title="Add from Files" onClose={onClose}>
      <div className="grid gap-3">
        <input className={inputClass} placeholder="Find a file" aria-label="Search your files" value={q} onChange={(e) => setQ(e.target.value)} />
        <ul className="ui-list max-h-72 overflow-y-auto">
          {files.map((f) => (
            <li key={f.id}>
              <button type="button" className="ui-row" onClick={() => take(f)} disabled={!!busy}>
                <span className="ui-row-title min-w-0 flex-1 truncate">{f.name}</span>
                <span className="ui-row-right">{(f.size_bytes / 1048576).toFixed(1)} MB</span>
              </button>
            </li>
          ))}
          {!files.length && <li className="ui-small px-4 py-3">Nothing found.</li>}
        </ul>
        {busy && <Spinner label={busy} />}
        {error && <Callout kind="danger">{error}</Callout>}
      </div>
    </Modal>
  );
}

export function ClockWarning() {
  const { vault } = useVault();
  const text = clockDriftText(vault.serverTimeOffsetMs);
  return text ? <Callout kind="warn">{text}</Callout> : null;
}

export const VAULT_PREFS = "vault-prefs";

/** Whether a vault shows its sites' own icons. Off unless turned on, per vault. */
export function VaultIconsToggle({ vaultId, title = "The sites' own icons" }: { vaultId: string; title?: string }) {
  const { vault, version, bump, toast } = useVault();
  const row = useMemo(() => {
    void version;
    return vault.allItems({ includeSystem: true }).find((i) => i.vaultId === vaultId && i.body.kind === "prefs" && i.body.title === VAULT_PREFS);
  }, [vault, vaultId, version]);
  const flip = async (icon: boolean) => {
    try {
      if (row) await vault.update(row.id, { ...row.body, icon });
      else await vault.saveNew(vaultId, newBody("prefs", VAULT_PREFS, { icon }));
      vault.sync().catch(() => undefined);
      bump();
    } catch (err) {
      toast(errorText(err), "err");
    }
  };
  return <ToggleRow title={title} detail="Fetched through your server, which sees each site's name at that moment" checked={!!row?.body.icon} onChange={(v) => void flip(v)} />;
}

/** Rename or delete a folder. The items in it stay, just out of the folder. */
export function FolderTools({ folderId }: { folderId: string }) {
  const { vault, bump, go, toast } = useVault();
  const [renaming, setRenaming] = useState(false);
  const folder = vault.get(folderId);
  const [name, setName] = useState(folder?.body.title ?? "");
  if (!folder) return null;
  const remove = async () => {
    if (!(await confirm({ title: `Delete the folder ${folder.body.title}?`, message: "What's in it stays in your vault.", confirmLabel: "Delete folder", danger: true }))) return;
    for (const i of vault.allItems()) {
      if (i.body.folderId === folderId) await vault.update(i.id, { ...i.body, folderId: null });
    }
    await vault.trashItem(folderId);
    vault.sync().catch(() => undefined);
    bump();
    go("all");
    toast("Folder deleted");
  };
  const items: MenuItem[] = [
    { label: "Rename", onSelect: () => setRenaming(true) },
    { type: "divider" },
    { label: "Delete folder", danger: true, onSelect: () => void remove() },
  ];
  return (
    <>
      <MenuButton label={`More for ${folder.body.title}`} items={items} />
      {renaming && (
        <Modal title="Rename folder" onClose={() => setRenaming(false)}>
          <form
            className="grid gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              await vault.update(folderId, { ...folder.body, title: name.trim() });
              vault.sync().catch(() => undefined);
              bump();
              setRenaming(false);
            }}
          >
            <Label text="Name"><input className={inputClass} data-autofocus="" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Label>
            <Button kind="primary" type="submit" block disabled={!name.trim()}>Save</Button>
          </form>
        </Modal>
      )}
    </>
  );
}

/** Everything that happens with the sheet: picked up after a reload, printed again, and after a
 *  new Secret Key. Save it, then prove it by typing its last group. */
export function KitGate({ onDone, fresh, again }: { /** Also for later: it comes back the next time the vault opens, until it has been saved. */ onDone: () => void; fresh?: boolean; again?: boolean }) {
  const { vault, platform } = useVault();
  const [encoded, setEncoded] = useState("");
  const [username, setUsername] = useState("");
  // A broken or hostile server mustn't be able to wall off the vault on this device.
  const [couldntTell, setCouldntTell] = useState(false);
  useEffect(() => {
    void (async () => {
      const raw = await vault.loadSecretKey();
      if (raw) {
        setEncoded(await encodeSecretKey(raw));
        raw.fill(0);
      }
    })();
    if (vault.userId) void vault.api.userKeys(vault.userId).then((k) => setUsername(k.username)).catch(() => undefined);
  }, [vault]);
  return (
    <Modal title={fresh ? "Your new recovery sheet" : "Your recovery sheet"} onClose={onDone}>
      <div data-testid="kit-gate" className="grid gap-4">
        {fresh ? <Callout kind="warn">Your old sheet doesn't work any more. Keep this one instead.</Callout> : !again && <p>You haven't saved it yet. A new device may ask for the key on it when your vault password alone isn't enough.</p>}
        <SheetSteps
          encoded={encoded}
          serverUrl={platform.baseUrl}
          username={username}
          onProven={async () => {
            try {
              await vault.api.confirmKit();
              onDone();
            } catch (e) {
              setCouldntTell(true);
              throw e;
            }
          }}
        />
        {couldntTell && <Button block onClick={onDone}>Carry on for now</Button>}
      </div>
    </Modal>
  );
}
