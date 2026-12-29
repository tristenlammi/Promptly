// One entry opened: what it is, its lines, who can use it, and everything that goes with it.
import { Archive, ArchiveRestore, ArrowLeft, Download, ExternalLink, Fingerprint, Globe, History, KeyRound, Paperclip, Pencil, RefreshCw, Send, Star, StickyNote, Trash2, Users } from "lucide-react";
import { useEffect, useState } from "react";

import { confirm } from "../../components/shared/ConfirmDialog";
import { type MenuItem, MenuButton } from "../../components/shared/Menu";
import { expiryOf, daysBetween, localToday } from "../core/alerts";
import { downloadAttachment, streamAttachment, uploadAttachment } from "../core/attachments";
import { b64u, randomBytes, randomUuid } from "../core/bytes";
import { reasonText } from "../core/checkup";
import type { AttachmentRef, Item, ItemBody } from "../core/model";
import { andList, linesOf, siteOf } from "../core/show";
import { toOtpauth } from "../core/totp";
import { ClockWarning, FromFiles } from "./Connections";
import { ReminderPanel } from "./ExpiryAlerts";
import { KIND_LABEL } from "./fields";
import { downloadBlob, Button, Callout, errorText, IconButton, Modal, safeHref, SecretRow, Spinner, useVault } from "./kit";
import { CopyLine, dayText, Faces, Tile } from "./parts";
import { QrImage } from "./qr";

/** Above this an attachment goes straight to disk where the browser can do that. */
const STREAM_FROM = 32 * 1024 * 1024;

const sizeText = (n: number) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);

export function wifiQr(b: ItemBody): string {
  const esc = (s: string) => s.replace(/([\\;,":])/g, "\\$1");
  return `WIFI:T:${b.wifiSecurity ?? "WPA"};S:${esc(b.ssid ?? "")};P:${esc(b.wifiPassword ?? "")};;`;
}

export function History_({ item, onClose, onRestore }: { item: Item; onClose: () => void; onRestore: (b: ItemBody) => void }) {
  const { vault } = useVault();
  const [versions, setVersions] = useState<{ revision: number; createdAt: string; body: ItemBody }[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    vault.versions(item.id).then(setVersions).catch((e) => setError(errorText(e)));
  }, [vault, item.id]);
  return (
    <Modal title="History" onClose={onClose} wide>
      {(item.body.passwordHistory?.length ?? 0) > 0 && (
        <section className="mb-4">
          <h3 className="pw-h3">Earlier passwords</h3>
          <div className="pw-lines">
          {item.body.passwordHistory!.map((h, i) => (
            <SecretRow key={i} label={new Date(h.at).toLocaleString()} value={h.password} what="Old password" />
          ))}
          </div>
        </section>
      )}
      <h3 className="pw-h3">Earlier versions</h3>
      {error && <Callout kind="danger">{error}</Callout>}
      {versions === null && !error && <Spinner label="Looking…" />}
      {versions?.length === 0 && <p className="ui-small px-1">No earlier versions.</p>}
      {!!versions?.length && <ul className="pw-lines">
        {versions?.map((v) => (
          <li key={v.revision} className="pw-line" data-low="">
            <span className="pw-line-words"><span>{v.body.title}</span><span className="pw-line-label">{new Date(v.createdAt).toLocaleString()}</span></span>
            <Button small onClick={() => onRestore(v.body)}>Restore</Button>
          </li>
        ))}
      </ul>}
    </Modal>
  );
}

export function ConflictPicker({ item }: { item: Item }) {
  const { vault, bump, toast } = useVault();
  const conflicts = item.body.conflicts ?? [];
  if (!conflicts.length) return null;
  const drop = async (i: number, use: boolean) => {
    const c = conflicts[i];
    const rest = conflicts.filter((_, n) => n !== i);
    const next: ItemBody = use ? ({ ...(c.body as ItemBody), createdAt: item.body.createdAt, updatedAt: item.body.updatedAt, conflicts: rest } as ItemBody) : { ...item.body, conflicts: rest };
    if (!next.conflicts?.length) delete next.conflicts;
    await vault.update(item.id, next);
    vault.sync().catch(() => undefined);
    bump();
    toast("Saved");
  };
  return (
    <Callout kind="warn">
      <div className="font-medium">Changed in two places at once</div>
      <p className="ui-small mb-2">What's shown is one of the two. Pick which to keep; nothing was lost.</p>
      {conflicts.map((c, i) => {
        const b = c.body as ItemBody;
        return (
          <div key={i} className="mt-2 rounded-[14px] bg-[var(--card)] p-3">
            <div className="ui-small">The other one, {new Date(c.at).toLocaleString()}</div>
            {b.username !== undefined && <div>Username: {b.username}</div>}
            {b.password !== undefined && <SecretRow label="Password" value={String(b.password)} />}
            {b.notes !== undefined && <div>Notes: {b.notes}</div>}
            <div className="mt-2 flex flex-wrap gap-2">
              <Button small onClick={() => drop(i, true)}>Use this one</Button>
              <Button small onClick={() => drop(i, false)}>Keep what's shown</Button>
            </div>
          </div>
        );
      })}
    </Callout>
  );
}

export function Attachments({ item, canEdit }: { item: Item; canEdit: boolean }) {
  const { vault, platform, bump, toast } = useVault();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [picking, setPicking] = useState(false);
  const list = item.body.attachments ?? [];

  const add = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    setBusy(`Encrypting ${file.name}…`);
    try {
      await vault.sync();
      // An interrupted upload picks up where it stopped, if the same file's chosen again.
      // The record's name holds no file name, and the record knows the file's first chunk: another
      // file of the same name and size must not end up with this one's chunks.
      const hashOf = async (b: BufferSource) => b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
      const resumeName = `upload_resume:${await hashOf(new TextEncoder().encode(`${item.id}\u0000${file.name}\u0000${file.size}`))}`;
      const fingerprint = await hashOf(await file.slice(0, 1024 * 1024).arrayBuffer());
      let resume = await vault.getDeviceSealed<{ id: string; key: string; fingerprint?: string }>(resumeName).catch(() => null);
      if (!resume || resume.fingerprint !== fingerprint) {
        resume = { id: randomUuid(), key: b64u(randomBytes(32)), fingerprint };
        await vault.putDeviceSealed(resumeName, resume);
      }
      const ref = await uploadAttachment(platform.api, item.vaultId, item.id, file, (d, t) => setBusy(`Uploading ${file.name}: ${d} of ${t} MB`), resume);
      await vault.store.deleteMeta(resumeName);
      const fresh = vault.get(item.id)!;
      await vault.update(item.id, { ...fresh.body, attachments: [...(fresh.body.attachments ?? []), ref] });
      await vault.sync();
      bump();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };

  const get = async (ref: AttachmentRef) => {
    setError("");
    setBusy(`Downloading ${ref.name}…`);
    try {
      // Chromium can write straight to a file the person picks, so a big attachment needn't fit
      // in memory. Other browsers have to hold it all first. A damaged file is removed, not kept.
      const picker = (window as unknown as { showSaveFilePicker?: (o: { suggestedName: string }) => Promise<{ createWritable(): Promise<{ write(d: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }> }> }).showSaveFilePicker;
      if (picker && ref.size > STREAM_FROM) {
        let handle: Awaited<ReturnType<typeof picker>> | null = null;
        try {
          handle = await picker.call(window, { suggestedName: ref.name });
        } catch (e) {
          if ((e as { name?: string }).name === "AbortError") return; // They cancelled.
          // The picker isn't available here after all, so the ordinary way below.
        }
        if (handle) {
          const out = await handle.createWritable();
          try {
            await streamAttachment(platform.api, item.vaultId, item.id, ref, (part) => out.write(part));
            await out.close();
          } catch (e) {
            await out.abort().catch(() => undefined);
            throw e;
          }
          return;
        }
      }
      const data = await downloadAttachment(platform.api, item.vaultId, item.id, ref);
      downloadBlob(data, ref.name, "application/octet-stream");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };

  const remove = async (ref: AttachmentRef) => {
    if (!(await confirm({ title: `Remove ${ref.name}?`, message: "The file is deleted for good. It isn't kept in Recently deleted.", confirmLabel: "Remove", danger: true }))) return;
    try {
      await platform.api.attachmentDelete(item.vaultId, ref.id);
    } catch {
      /* the file row goes either way; a sweep catches a stray */
    }
    await vault.update(item.id, { ...item.body, attachments: list.filter((a) => a.id !== ref.id) });
    vault.sync().catch(() => undefined);
    bump();
    toast("File removed");
  };

  return (
    <section aria-label="Files" className="pw-lines">
      {list.map((a) => (
        <div key={a.id} className="pw-line" data-low="">
          <Paperclip className="mr-3 h-5 w-5 shrink-0 text-[var(--text-muted)]" />
          <span className="pw-line-words"><span className="truncate">{a.name}</span><span className="pw-line-label">{sizeText(a.size)}</span></span>
          <IconButton label={`Download ${a.name}`} onClick={() => get(a)}><Download className="h-4 w-4" /></IconButton>
          {canEdit && <IconButton label={`Remove ${a.name}`} onClick={() => remove(a)}><Trash2 className="h-4 w-4" /></IconButton>}
        </div>
      ))}
      {canEdit && (
        <div className="pw-files">
          <label className="ui-btn ui-reach cursor-pointer" data-size="sm" data-variant="secondary">
            <Paperclip className="h-4 w-4" /> Attach a file
            <input type="file" aria-label="Attach a file" className="sr-only" onChange={(e) => add(e.target.files?.[0])} />
          </label>
          <Button small kind="ghost" onClick={() => setPicking(true)}>From Files</Button>
        </div>
      )}
      {picking && <FromFiles item={item} onClose={() => setPicking(false)} />}
      {busy && <div className="px-4 py-2"><Spinner label={busy} /></div>}
      {error && <Callout kind="danger">{error}</Callout>}
    </section>
  );
}

/** What an opened entry can do besides being copied, the same in both layouts. */
export function useEntry(item: Item) {
  const { vault, people, bump, toast, open, go, wide } = useVault();
  const [sheet, setSheet] = useState<"history" | null>(null);
  const b = item.body;
  const role = people.vaults.find((v) => v.id === item.vaultId)?.role ?? "manage";
  const canEdit = role === "manage" || role === "edit";
  const fillOnly = !vault.canReveal(item.vaultId);
  // What somebody else shared is theirs to pass on. What's in a shared vault goes by that vault.
  const canShare = vault.isOwn(item.vaultId) || (vault.isDirect(item.vaultId) && role === "manage");

  const save = async (next: ItemBody) => {
    await vault.update(item.id, next);
    vault.sync().catch(() => undefined);
    bump();
  };
  const putBack = async () => {
    try {
      await vault.restoreItem(item.id);
      vault.sync().catch(() => undefined);
      bump();
    } catch (e) {
      toast(errorText(e), "err");
    }
  };
  const remove = async () => {
    try {
      await vault.trashItem(item.id);
    } catch (e) {
      return toast(errorText(e), "err");
    }
    vault.sync().catch(() => undefined);
    if (!wide) go("all");
    bump();
    toast(`${b.title} deleted`, "ok", { label: "Undo", run: () => void putBack() });
  };
  const putAway = async () => {
    await save({ ...b, archived: !b.archived });
    toast(b.archived ? `${b.title} is back in the list` : `${b.title} put away`, "ok", { label: "Undo", run: () => { const now = vault.get(item.id); if (now) void save({ ...now.body, archived: b.archived }); } });
  };
  const keep = () => save({ ...b, favorite: !b.favorite });
  const menu: MenuItem[] = [
    canEdit && !fillOnly && b.kind === "login" && !!b.password && { label: b.pendingPassword ? "Finish changing the password" : "Change the password", icon: RefreshCw, onSelect: () => open({ t: "fix", id: item.id }) },
    !fillOnly && { label: "Send it once", icon: Send, onSelect: () => open({ t: "once", id: item.id }) },
    !fillOnly && { label: "Earlier versions", icon: History, onSelect: () => setSheet("history") },
    { type: "divider" },
    canEdit && { label: b.archived ? "Put back in the list" : "Put away", icon: b.archived ? ArchiveRestore : Archive, onSelect: () => void putAway() },
    canEdit && { label: "Delete", icon: Trash2, danger: true, onSelect: () => void remove() },
  ];
  const sheets = sheet === "history" && (
    <History_
      item={item}
      onClose={() => setSheet(null)}
      onRestore={(old) => {
        setSheet(null);
        const { conflicts: _c, seq: _s, ...was } = old;
        // As it was then, with the passwords since kept in its history.
        void save({ ...was, createdAt: b.createdAt, updatedAt: b.updatedAt, passwordHistory: b.passwordHistory } as ItemBody).then(() => toast("Put back as it was", "ok", { label: "Undo", run: () => void save({ ...b, passwordHistory: vault.get(item.id)?.body.passwordHistory }) }));
      }}
    />
  );
  return { canEdit, canShare, fillOnly, keep, menu, sheets, remove, save };
}

/** "Runs out in 7 weeks", when that's soon. */
export function runsOut(b: ItemBody): string | null {
  const on = expiryOf(b);
  if (!on) return null;
  const days = daysBetween(localToday(), on);
  if (days > 62) return null;
  if (days < 0) return `Ran out ${days === -1 ? "yesterday" : `on ${dayText(`${on}T12:00`)}`}`;
  if (days === 0) return "Runs out today";
  if (days < 14) return `Runs out in ${days} ${days === 1 ? "day" : "days"}`;
  return `Runs out in ${Math.round(days / 7)} weeks`;
}

/** Everything that goes with it besides its lines: places, passkeys, notes, files, its setup key. */
export function Extras({ item, canEdit, fillOnly }: { item: Item; canEdit: boolean; fillOnly: boolean }) {
  const b = item.body;
  const urls = (b.urls ?? []).filter((u) => u.url);
  return (
    <>
      {(!!b.passkeys?.length || (!!b.notes && b.kind !== "note") || urls.length > 1) && (
        <div className="pw-lines">
          {b.passkeys?.map((p) => (
            <div key={p.credentialId} className="pw-line" data-testid="passkey">
              <Fingerprint className="mr-3 h-5 w-5 shrink-0 text-[var(--text-muted)]" />
              <span className="pw-line-words"><span>Passkey saved</span><span className="pw-line-label">{p.userName || p.rpName || p.rpId}, made {dayText(p.createdAt)}. Signs you in on your phone and in Promptly's browser.</span></span>
            </div>
          ))}
          {b.notes && b.kind !== "note" && (
            <div className="pw-line">
              <StickyNote className="mr-3 h-5 w-5 shrink-0 self-start text-[var(--text-muted)]" />
              <span className="pw-line-words whitespace-pre-wrap">{b.notes}</span>
            </div>
          )}
          {urls.length > 1 && urls.map((u, i) => <SiteLine key={i} url={u.url} />)}
        </div>
      )}
      {b.kind === "wifi" && b.ssid && !fillOnly && <WifiCode body={b} />}
      <Attachments item={item} canEdit={canEdit} />
      {!!b.totp?.secret && !fillOnly && (
        <div className="pw-lines" data-testid="setup-key">
          <SecretRow label="Setup key for the one-time code" value={toOtpauth(b.totp)} what="Setup key" />
        </div>
      )}
    </>
  );
}

function SiteLine({ url }: { url: string }) {
  const href = safeHref(url);
  return (
    <div className="pw-line" data-low="">
      <Globe className="mr-3 h-5 w-5 shrink-0 text-[var(--text-muted)]" />
      <span className="pw-line-words break-all">{url}</span>
      {href && (
        <a className="ui-ib ui-reach" href={href} target="_blank" rel="noreferrer noopener" aria-label={`Open ${url}`}><ExternalLink className="h-[18px] w-[18px]" /></a>
      )}
    </div>
  );
}

function WifiCode({ body }: { body: ItemBody }) {
  const [on, setOn] = useState(false);
  return (
    <div className="pw-lines">
      {on ? (
        <div className="grid justify-items-center gap-2 p-5"><QrImage text={wifiQr(body)} /><p className="ui-small">Point a phone's camera at it to join.</p></div>
      ) : (
        <button type="button" className="pw-line" data-low="" onClick={() => setOn(true)}><span className="pw-line-words">Show a square to scan, so a guest can join</span></button>
      )}
    </div>
  );
}

/** An entry that asks for the vault password first, until it's given. */
export function Closed({ item, onPass }: { item: Item; onPass: () => void }) {
  const { confirmIt } = useVault();
  return (
    <div className="pw-big pt-10">
      <Tile item={item} size={56} />
      <h2 className="pw-card-name">{item.body.title}</h2>
      <p className="ui-small">This one asks for your vault password first.</p>
      <Button onClick={() => void confirmIt(item).then((ok) => ok && onPass())}><KeyRound className="h-4 w-4" /> Open it</Button>
    </div>
  );
}

export function Detail({ item, onBack }: { item: Item; onBack?: () => void }) {
  const { vault, people, check, open, go } = useVault();
  const { canEdit, canShare, fillOnly, keep, menu, sheets } = useEntry(item);
  const [passed, setPassed] = useState(false);
  const b = item.body;
  const lines = linesOf(item, fillOnly);
  const who = people.of(item);
  const named = !vault.isOwn(item.vaultId) && !vault.isDirect(item.vaultId);
  const site = siteOf(item);
  const href = safeHref(b.urls?.find((u) => u.url)?.url ?? "");
  const found = check.list?.find((f) => f.item.id === item.id);
  const soon = runsOut(b);
  const closed = !!b.reprompt && !passed;
  return (
    <>
      <div className="pw-detail-bar">
        {onBack && <button type="button" data-back="" className="ui-ib ui-reach" aria-label="Back" onClick={onBack}><ArrowLeft className="h-5 w-5" /></button>}
        <span className="flex-1" />
        {!closed && (
          <>
            {canEdit && (
              <IconButton label={b.favorite ? "Don't keep at the top" : "Keep at the top"} pressed={!!b.favorite} onClick={() => void keep()}>
                <Star className={`h-[19px] w-[19px] ${b.favorite ? "pw-done fill-current !text-[var(--text)]" : ""}`} />
              </IconButton>
            )}
            <MenuButton label={`More for ${b.title}`} items={menu} />
            {canEdit && <Button kind="ghost" onClick={() => open({ t: "edit", id: item.id })}><Pencil className="h-4 w-4" /> Edit</Button>}
          </>
        )}
      </div>
      {closed ? (
        <Closed item={item} onPass={() => setPassed(true)} />
      ) : (
        <article className="pw-card" data-in="" aria-label={b.title}>
          <header className="pw-card-head">
            <Tile item={item} size={56} />
            <div className="min-w-0 flex-1">
              <h2 className="pw-card-name">{b.title}</h2>
              <p className="ui-small truncate">{site ?? KIND_LABEL[b.kind] ?? b.kind}{b.tags?.length ? `, ${b.tags.join(", ")}` : ""}</p>
            </div>
            {href && <a className="ui-btn" data-variant="secondary" href={href} target="_blank" rel="noreferrer noopener">Open</a>}
          </header>
          {b.pendingPassword ? (
            <div className="pw-warn"><span className="min-w-0 flex-1">A new password is waiting for {b.title} to take it.</span><Button onClick={() => open({ t: "fix", id: item.id })}>Finish</Button></div>
          ) : (
            found && canEdit && <div className="pw-warn" data-testid="found"><span className="min-w-0 flex-1">{reasonText(found)}.</span><Button onClick={() => open({ t: "fix", id: item.id })}>Change it</Button></div>
          )}
          {soon && <div className="pw-warn"><span className="min-w-0 flex-1">{soon}.</span></div>}
          <ConflictPicker item={item} />
          {fillOnly && <Callout>This was shared so you can fill it, not see it. That isn't a lock: this device holds the key, so someone determined could still get at it.</Callout>}
          {b.totp?.secret && <ClockWarning />}
          {lines.length > 0 && <section aria-label="What's saved" className="pw-lines">{lines.map((l) => <CopyLine key={l.id} item={item} line={l} />)}</section>}
          <ReminderPanel item={item} canEdit={canEdit} />
          <button type="button" className="pw-lines pw-line" data-low="" data-testid="who" disabled={!canShare && !named} onClick={() => (canShare ? open({ t: "share", id: item.id }) : go(`family/vault/${item.vaultId}`))}>
            {who.length ? <Faces people={who} /> : <Users className="h-5 w-5 shrink-0 text-[var(--text-muted)]" />}
            <span className="pw-line-words pl-3">{named ? `Everyone in ${people.nameOf(item.vaultId)} can use this` : whoText(who, people.nameOf(item.vaultId))}</span>
            {canShare && <span className="px-2 text-[var(--text-muted)]">{who.length ? "Change" : "Share"}</span>}
          </button>
          <Extras item={item} canEdit={canEdit} fillOnly={fillOnly} />
          <p className="ui-small px-1">{b.kind === "login" && b.passwordChangedAt ? `Password changed ${dayText(b.passwordChangedAt)}` : `Changed ${dayText(b.updatedAt)}`}</p>
        </article>
      )}
      {sheets}
    </>
  );
}

export function whoText(who: { name: string }[], vaultName: string): string {
  if (!who.length) return "Only you";
  if (vaultName === "Everyone at home") return "Everyone at home can use this";
  return `${andList(who.map((w) => w.name))} can use this`;
}
