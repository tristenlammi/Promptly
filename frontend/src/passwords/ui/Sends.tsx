// Send something once: a password or a file, with an expiry and a view limit, for someone
// who may have no account. What you've sent is remembered in your own vault, so the
// server never knows what any of them are called.
import { isSendLink } from "../core/connections";
import { Copy } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { type MenuItem, MenuButton } from "../../components/shared/Menu";
import { Segmented } from "../../components/shared/Segmented";
import { b64u } from "../core/bytes";
import { newBody } from "../core/model";
import { createSend, MAX_SEND_FILE, type SendPayload } from "../core/send";
import { Button, Callout, errorText, inputClass, Label, Modal, useVault } from "./kit";
import { Page } from "./Page";

type SendRow = { id: string; expires_at: string; views_left: number | null; has_password: boolean; disabled: boolean; created_at: string };
type Person = { id: string; username: string; has_vault: boolean };

export function SendsScreen() {
  const { vault, version, bump, toast, copy } = useVault();
  const [rows, setRows] = useState<SendRow[]>([]);
  const [creating, setCreating] = useState(false);
  const [posting, setPosting] = useState<{ id: string; link: string; via: "rooms" | "mail" } | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setRows(await vault.api.request<SendRow[]>("GET", "/sends"));
    } catch (e) {
      setError(errorText(e));
    }
  }, [vault]);
  useEffect(() => {
    void load();
  }, [load, version]);

  const [personal, setPersonal] = useState<string | null>(null);
  useEffect(() => {
    vault.personalVaultId().then(setPersonal).catch(() => setPersonal(null));
  }, [vault, version]);

  const records = useMemo(() => {
    void version;
    const out = new Map<string, { itemId: string; title: string; link: string }>();
    // Your own vault's only: anyone who can edit a shared one could otherwise replace a Send's
    // name and the link you'd copy.
    for (const i of vault.allItems({ includeSystem: true })) {
      if (i.body.kind === "send" && i.body.notes && !i.deleted && i.vaultId === personal && isSendLink(i.body.notes, i.body.sendId ?? "")) out.set(i.body.sendId ?? "", { itemId: i.id, title: i.body.title, link: i.body.notes });
    }
    return out;
  }, [vault, version, personal]);

  const remove = async (id: string) => {
    try {
      await vault.api.request("DELETE", `/sends/${id}`);
      const r = records.get(id);
      if (r) {
        await vault.trashItem(r.itemId);
        await vault.purgeItem(r.itemId);
      }
      bump();
      toast("The link is gone");
      await load();
    } catch (e) {
      toast(errorText(e), "err");
    }
  };

  return (
    <Page title="Send something once" parent="settings/tools" sub="A link for a password or a file, for somebody without an account here. It locks after it's been opened, or after a few days." action={<Button kind="primary" onClick={() => setCreating(true)}>New link</Button>}>
      {error && <Callout kind="danger">{error}</Callout>}
      {rows.length === 0 && !error && <Callout>Nothing sent right now.</Callout>}
      {rows.length > 0 && (
        <ul className="pw-lines">
          {rows.map((r) => {
            const rec = records.get(r.id);
            const expired = new Date(r.expires_at).getTime() < Date.now() || r.views_left === 0;
            const more: MenuItem[] = [
              rec && !expired && { label: "Send it in Rooms", onSelect: () => setPosting({ id: r.id, link: rec.link, via: "rooms" }) },
              rec && !expired && { label: "Send it by Mail", onSelect: () => setPosting({ id: r.id, link: rec.link, via: "mail" }) },
              { label: expired ? "Remove from the list" : "Stop the link", danger: true, onSelect: () => void remove(r.id) },
            ];
            return (
              <li key={r.id} data-testid="send-row" className="pw-line">
                <span className="pw-line-words">
                  <span className="truncate font-medium">{rec?.title ?? "Sent from another device"}</span>
                  <span className="pw-line-label">
                    {expired ? "Finished" : `Works until ${new Date(r.expires_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`}
                    {!expired && r.views_left !== null && `, opens ${r.views_left === 1 ? "once more" : `${r.views_left} more times`}`}
                    {r.has_password && ", with a password"}
                  </span>
                </span>
                {rec && !expired && <Button onClick={() => copy(rec.link, "Link", true)}><Copy className="h-4 w-4" /> Copy link</Button>}
                <MenuButton label="More for this link" items={more} />
              </li>
            );
          })}
        </ul>
      )}
      {creating && <NewSend onClose={() => setCreating(false)} onMade={async () => { setCreating(false); await load(); }} />}
      {posting && <PostSend {...posting} onClose={() => setPosting(null)} />}
    </Page>
  );
}

function NewSend({ onClose, onMade }: { onClose: () => void; onMade: () => Promise<void> }) {
  const { vault, platform, bump, copy } = useVault();
  const [mode, setMode] = useState<"text" | "file">("text");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [days, setDays] = useState(7);
  const [views, setViews] = useState("1");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [made, setMade] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      let payload: SendPayload;
      if (mode === "text") {
        if (!text) throw new Error("Add what you want to send.");
        payload = { kind: "text", title, text };
      } else {
        if (!file) throw new Error("Choose a file.");
        if (file.size > MAX_SEND_FILE) throw new Error("A file can be up to 7 MB.");
        payload = { kind: "file", title, name: file.name, mime: file.type || undefined, data: b64u(new Uint8Array(await file.arrayBuffer())) };
      }
      if (password && password.length < 8) throw new Error("Use at least 8 characters for the password, or leave it empty.");
      const limit = views.trim() ? Number(views) : null;
      if (limit !== null && (!Number.isInteger(limit) || limit < 1)) throw new Error("Views must be a whole number, or empty for no limit.");
      const { id, link } = await createSend(vault.api, platform.baseUrl, payload, { days, views: limit, password: password || undefined });
      await vault.saveNew(await vault.personalVaultId(), newBody("send", title || (file?.name ?? "Text"), { notes: link, sendId: id }));
      bump();
      setMade(link);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (made) {
    return (
      <Modal title="Your link is ready" onClose={() => void onMade()}>
        <div className="grid gap-4">
          <p className="pw-words break-all font-mono !text-[13px]" data-testid="send-link">{made}</p>
          <Button kind="primary" block onClick={() => copy(made, "Link", true)}>Copy link</Button>
          {password && <Callout>Tell them the password some other way, not in the same message as the link.</Callout>}
          <Button kind="ghost" block onClick={() => void onMade()}>Done</Button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title="A new link" onClose={onClose}>
      <div className="grid gap-4">
        <Segmented label="Words or a file" className="w-full" value={mode} onChange={setMode} options={[{ value: "text", label: "Words" }, { value: "file", label: "A file" }]} />
        <Label text="What is it?" hint="So you can tell your links apart. They see it too.">
          <input className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
        </Label>
        {mode === "text" ? (
          <Label text="What to send">
            <textarea className={inputClass} rows={4} value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" spellCheck={false} />
          </Label>
        ) : (
          <Label text="File, up to 7 MB">
            <input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </Label>
        )}
        <Label text={`Lasts ${days} day${days === 1 ? "" : "s"}`}>
          <input type="range" className="h-11 w-full accent-[var(--accent)]" min={1} max={30} value={days} onChange={(e) => setDays(Number(e.target.value))} />
        </Label>
        <Label text="How many times it can open" hint="Leave empty for no limit, until it expires.">
          <input className={inputClass} inputMode="numeric" value={views} onChange={(e) => setViews(e.target.value)} />
        </Label>
        <Label text="Password (optional)" hint="Asked for before it opens. A good idea if the link goes through Rooms or Mail.">
          <input className={inputClass} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Label>
        {error && <Callout kind="danger">{error}</Callout>}
        <Button kind="primary" block busy={busy} onClick={submit}>Make the link</Button>
      </div>
    </Modal>
  );
}

function PostSend({ id, link, via, onClose }: { id: string; link: string; via: "rooms" | "mail"; onClose: () => void }) {
  const { vault, toast } = useVault();
  const [people, setPeople] = useState<Person[]>([]);
  const [userId, setUserId] = useState("");
  const [to, setTo] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (via === "rooms") void vault.api.request<Person[]>("GET", "/people").then(setPeople).catch((e) => setError(errorText(e)));
  }, [vault, via]);

  const post = async () => {
    try {
      await vault.api.request("POST", `/sends/${id}/via-${via}`, via === "rooms" ? { link, user_id: userId } : { link, to });
      toast(via === "rooms" ? "Posted in Rooms" : "Queued in Mail");
      onClose();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <Modal title={via === "rooms" ? "Send in Rooms" : "Send by Mail"} onClose={onClose}>
      <div className="grid gap-4">
        <Callout kind="warn">The link passes through your Promptly server this way, and the link is enough to open it unless it has a password. Copying the link and sending it some other way is safer.</Callout>
        {via === "rooms" ? (
          <Label text="Who to">
            <select className={inputClass} value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">Choose someone</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.username}</option>)}
            </select>
          </Label>
        ) : (
          <Label text="Their email address">
            <input className={inputClass} type="email" value={to} onChange={(e) => setTo(e.target.value)} />
          </Label>
        )}
        {error && <Callout kind="danger">{error}</Callout>}
        <Button kind="primary" block disabled={via === "rooms" ? !userId : !to} onClick={post}>Send the link</Button>
      </div>
    </Modal>
  );
}
