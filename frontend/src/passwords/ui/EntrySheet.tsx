// Adding and changing an entry. A new login is three boxes: what for, who you are there (filled
// in with the usual), and a password that's already made. Everything else opens when wanted.
import { ChevronRight, ImageUp, Plus, QrCode, RefreshCw, Trash2 } from "lucide-react";
import { type FormEvent, type InputHTMLAttributes, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { confirm } from "../../components/shared/ConfirmDialog";
import { MenuButton } from "../../components/shared/Menu";
import { Segmented } from "../../components/shared/Segmented";
import { ToggleRow } from "../../components/shared/Toggle";
import { aliasApi } from "../core/aliases";
import { generateForSite } from "../core/generator";
import { hostOf, ITEM_MATCHES, URL_MATCHES } from "../core/match";
import { type CustomField, type ItemBody, type ItemKind, type LoginUrl, newBody, type UrlMatch } from "../core/model";
import { type Site, siteFrom, suggestSites, usualName } from "../core/sites";
import { parseOtpauth } from "../core/totp";
import { NewAliasButton } from "./Aliases";
import { ReminderFields, syncReminder } from "./ExpiryAlerts";
import { CREATABLE, FIELDS, KIND_LABEL } from "./fields";
import { Button, Callout, errorText, Eyelet, IconButton, inputClass, Label, Modal, useReveal, useVault } from "./kit";
import { StrengthMeter } from "./Strength";
import { decodeQrFile, scanQrFromCamera } from "./qr";

/** A box for something secret: dots, with the eye beside it. */
export function SecretInput({ label, start, className = "", ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; /** Showing from the start: it's only just been made or typed. */ start?: boolean }) {
  const reveal = useReveal();
  const [open, setOpen] = useState(!!start);
  const shown = open || reveal.shown;
  const press = reveal.eye.onPointerDown;
  return (
    <span className="relative block min-w-0 flex-1">
      <input {...rest} type={shown ? "text" : "password"} autoComplete="new-password" spellCheck={false} autoCapitalize="off" className={`${inputClass} pr-12 ${shown ? "font-mono" : ""} ${className}`} />
      <span className="absolute inset-y-0 right-0 flex items-center">
        <Eyelet
          label={label.toLowerCase()}
          reveal={{ ...reveal, shown, eye: { ...reveal.eye, onPointerDown: (e) => { if (open) { setOpen(false); return; } press(e); }, onClick: () => { if (open) return setOpen(false); reveal.eye.onClick(); } } }}
        />
      </span>
    </span>
  );
}

const FIRST: ItemKind[] = ["login", "card", "document", "note"];
const SHORT: Partial<Record<ItemKind, string>> = { document: "ID" };

export function EntrySheet({ id, start, vaultId, note, onClose, onSaved }: { id?: string; start: { kind?: string; title?: string; folderId?: string; /** Half typed before. */ body?: ItemBody; /** Found somewhere, to be checked and saved. */ prefill?: ItemBody }; vaultId?: string; note?: ReactNode; onClose: () => void; onSaved: (id: string, isNew: boolean) => void }) {
  const { vault, people, draft, go } = useVault();
  const usual = useMemo(() => usualName(vault.allItems().filter((i) => vault.isOwn(i.vaultId)).map((i) => i.body.username)), [vault]);
  const [initial] = useState<ItemBody>(() => {
    if (id) return vault.get(id)!.body;
    if (start.prefill) return start.prefill;
    const kind = (CREATABLE.includes(start.kind as ItemKind) ? start.kind : "login") as ItemKind;
    return blank(kind, start.title ?? "", usual, start.folderId);
  });
  const [body, setBody] = useState<ItemBody>(start.body ?? initial);
  const [target, setTarget] = useState(vaultId ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [otp, setOtp] = useState(body.totp?.secret ?? "");
  const [more, setMore] = useState((!!id || !!start.prefill) && !!(initial.totp || initial.notes || initial.kind !== "login"));
  /** The name of a folder made along with this, or null while one is chosen from the list. */
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [finer, setFiner] = useState(false);
  // An alias made for a login that isn't saved yet gets linked once it is.
  const [newAlias, setNewAlias] = useState<string | null>(null);
  const [picked, setPicked] = useState<Site | null>(null);
  /** The password made here, until they type one. One that was found somewhere isn't ours. */
  const made = useRef(start.prefill ? undefined : initial.password);
  const form = useRef<HTMLFormElement>(null);
  const folders = useMemo(() => vault.allItems({ includeSystem: true }).filter((i) => i.body.kind === "folder"), [vault]);
  const vaults = people.vaults.filter((v) => ["manage", "edit"].includes(v.role) && !vault.isDirect(v.id));
  useEffect(() => {
    if (!target) void vault.personalVaultId().then(setTarget);
  }, [vault, target]);

  const dirty = JSON.stringify(body) !== JSON.stringify(initial) || (!!start.body && !busy);
  const typed = dirty && (!!id || (body.title !== (start.title ?? "") || (body.kind === "login" && (body.password !== made.current || (body.username ?? "") !== (usual ?? ""))) || !!body.notes || !!otp || (FIELDS[body.kind] ?? []).some((f) => body[f.key])));

  // A lock half-way (or a closed tab) mustn't lose it.
  useEffect(() => {
    draft.current = typed ? { id, vaultId: target, body } : null;
  }, [draft, typed, body, id, target]);
  useEffect(
    () => () => {
      draft.current = null;
    },
    [draft],
  );
  useEffect(() => {
    if (!typed) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [typed]);

  const leave = async () => {
    if (await confirm({ title: id ? "Throw your changes away?" : "Throw this away?", message: id ? `What you changed in ${initial.title} isn't saved.` : "It isn't saved yet.", confirmLabel: "Throw away", cancelLabel: "Keep editing", danger: true })) onClose();
  };
  const close = () => (typed ? void leave() : onClose());
  const back = () => {
    if (!typed) return onClose();
    void leave();
    return false;
  };

  const set = (key: keyof ItemBody, value: unknown) => setBody((b) => ({ ...b, [key]: value }));
  const urls = body.urls ?? [];
  const regenerate = () => {
    const pw = generateForSite(hostOf(urls[0]?.url ?? siteFrom(body.title).url ?? ""));
    made.current = pw;
    set("password", pw);
  };

  const applyOtp = (text: string) => {
    setOtp(text);
    setError("");
    const t = text.trim();
    if (!t) return set("totp", null);
    if (t.startsWith("otpauth-migration://")) {
      setError("That square holds several accounts at once. Bring them in under Settings, Bring in passwords, From a picture of a square.");
      return set("totp", null);
    }
    if (t.startsWith("otpauth://") || t.startsWith("steam://")) {
      try {
        const cfg = parseOtpauth(t);
        setOtp(cfg.secret);
        set("totp", cfg);
      } catch (e) {
        setError(errorText(e));
      }
      return;
    }
    set("totp", { ...(body.totp ?? {}), secret: t.toUpperCase().replace(/\s/g, "") });
  };
  const otpFromImage = async (file: File | undefined) => {
    if (!file) return;
    const text = await decodeQrFile(file);
    if (text) applyOtp(text);
    else setError("There's no square to read in that picture.");
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!body.title.trim()) {
      setError(body.kind === "login" ? "What is it for?" : "Give it a name.");
      form.current?.querySelector<HTMLInputElement>("[data-name]")?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      const clean: ItemBody = { ...body, title: body.title.trim(), urls: urls.filter((u) => u.url.trim()) };
      if (!clean.urls?.length) delete clean.urls;
      if (!id && body.kind === "login") {
        // "Netflix", "netflix.com": the name and the address follow from either.
        const from = siteFrom(picked && picked.name === body.title.trim() ? picked.host : body.title);
        clean.title = from.title;
        if (!clean.urls && from.url) clean.urls = [{ url: from.url }];
      }
      if (body.kind === "login" || body.kind === "totp") {
        if (clean.totp?.secret) {
          if (!clean.totp.steam) parseOtpauth(`otpauth://totp/x?secret=${encodeURIComponent(clean.totp.secret)}`);
        } else {
          delete clean.totp;
        }
      }
      if (newFolder?.trim()) {
        const same = folders.find((f) => f.body.title === newFolder.trim());
        clean.folderId = (same ?? (await vault.saveNew(await vault.personalVaultId(), newBody("folder", newFolder.trim())))).id;
      }
      const saved = id ? await vault.update(id, clean) : await vault.saveNew(target || (await vault.personalVaultId()), clean);
      draft.current = null;
      if (newAlias && !id) await aliasApi(vault.api).edit(newAlias, { item_id: saved.id }).catch(() => undefined);
      const synced = vault.sync().catch(() => undefined);
      // If it fails, the entry says so and offers to put it back.
      await syncReminder(vault, saved, synced).catch(() => undefined);
      onSaved(saved.id, !id);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const setUrl = (i: number, next: Partial<LoginUrl>) => set("urls", urls.map((u, n) => (n === i ? { ...u, ...next } : u)));
  /** An address's own rule, or none to follow the login's. */
  const setUrlMatch = (i: number, match: UrlMatch | "") =>
    set("urls", urls.map((u, n) => {
      if (n !== i) return u;
      const { match: _old, ...rest } = u;
      return match ? { ...rest, match } : rest;
    }));
  const itemMatch = ITEM_MATCHES.find((m) => m.value === (body.match ?? "auto")) ?? ITEM_MATCHES[0];
  const fields = body.fields ?? [];
  const setField = (i: number, next: Partial<CustomField>) => set("fields", fields.map((f, n) => (n === i ? { ...f, ...next } : f)));
  const login = body.kind === "login";
  // Nobody types a card's brand by hand. It's there when something brought one along, and under More choices.
  const brand = body.kind === "card" && !initial.cardBrand;
  const boxes = (FIELDS[body.kind] ?? []).filter((d) => !(brand && d.key === "cardBrand"));
  const suggestions = login && !id && body.title !== picked?.name ? suggestSites(body.title) : [];
  const changeKind = (kind: ItemKind) => {
    const next = blank(kind, body.title, usual, start.folderId);
    made.current = next.password;
    setBody((b) => ({ ...next, title: b.title, notes: b.notes }));
    setOtp("");
    setMore(false);
    setFiner(false);
    setError("");
  };

  const websites = login && (id || finer) && (
    <div className="grid gap-2">
      <span className="ui-small font-medium">{urls.length > 1 ? "Websites" : "Website"}</span>
      {(urls.length ? urls : [{ url: "" }]).map((u, i) => (
        <div key={i} className="flex items-center gap-1">
          <input aria-label={`Website ${i + 1}`} className={inputClass} inputMode="url" autoCapitalize="off" value={u.url} placeholder="https://example.com" onChange={(e) => (urls.length ? setUrl(i, { url: e.target.value }) : set("urls", [{ url: e.target.value }]))} />
          {urls.length > 1 && <IconButton label={`Remove website ${i + 1}`} onClick={() => set("urls", urls.filter((_, n) => n !== i))}><Trash2 className="h-4 w-4" /></IconButton>}
        </div>
      ))}
      <Button small kind="ghost" className="w-fit" onClick={() => set("urls", [...(urls.length ? urls : [{ url: "" }]), { url: "" }])}><Plus className="h-4 w-4" /> Another website</Button>
    </div>
  );

  return (
    <Modal title={id ? `Edit ${initial.title || "entry"}` : `New ${(SHORT[body.kind] ?? KIND_LABEL[body.kind]).replace(/^(?!ID|API|SSH|Wi)[A-Z]/, (c) => c.toLowerCase())}`} onClose={close} onBack={back}>
      <form ref={form} onSubmit={submit} className="grid gap-4" aria-label={id ? "Edit entry" : "New entry"} noValidate>
        {note && <Callout>{note}</Callout>}
        {!id && !note && (
          <div className="flex items-center gap-1">
            <Segmented label="What to add" className="min-w-0 flex-1" value={FIRST.includes(body.kind) ? body.kind : ("" as ItemKind)} onChange={changeKind} options={FIRST.map((k) => ({ value: k, label: SHORT[k] ?? KIND_LABEL[k] }))} />
            <MenuButton label="More kinds" items={CREATABLE.filter((k) => !FIRST.includes(k)).map((k) => ({ label: KIND_LABEL[k], checked: body.kind === k, onSelect: () => changeKind(k) }))} />
          </div>
        )}
        <div className="grid gap-2">
          <Label text={login && !id ? "Website or app" : "Name"}>
            <input data-name="" data-autofocus={id ? undefined : ""} className={inputClass} value={body.title} autoComplete="off" placeholder={login && !id ? "Start typing, like Disney" : undefined} onChange={(e) => { set("title", e.target.value); setPicked(null); }} />
          </Label>
          {suggestions.length > 0 && (
            <div className="pw-sug">
              {suggestions.map((s) => (
                <Button
                  key={s.host}
                  small
                  onClick={() => {
                    setPicked(s);
                    setBody((b) => {
                      const next = { ...b, title: s.name, urls: [{ url: `https://${s.host}` }] };
                      if (b.password === made.current) next.password = made.current = generateForSite(s.host);
                      return next;
                    });
                    form.current?.querySelector<HTMLInputElement>("[data-user]")?.select();
                  }}
                >
                  {s.name} <span className="font-normal text-[var(--text-muted)]">{s.host}</span>
                </Button>
              ))}
            </div>
          )}
        </div>

        {login && (
          <>
            <Label text="Username or email">
              <input data-user="" className={inputClass} autoComplete="off" autoCapitalize="off" spellCheck={false} value={body.username ?? ""} onChange={(e) => set("username", e.target.value)} />
            </Label>
            <div className="grid gap-2">
              <Label text={!id && body.password && body.password === made.current ? "Password, made for you" : "Password"}>
                <span className="flex gap-1">
                  <SecretInput label="Password" start={!id} value={body.password ?? ""} onChange={(e) => set("password", e.target.value)} />
                  <IconButton label={id || !body.password ? "Make a new password" : "Make another password"} onClick={regenerate}><RefreshCw key={made.current} className="pw-turn h-[18px] w-[18px]" /></IconButton>
                </span>
              </Label>
              {body.password !== made.current && (!!start.prefill || body.password !== initial.password) && <StrengthMeter password={body.password ?? ""} inputs={[body.username ?? "", body.title]} />}
            </div>
            {websites}
          </>
        )}

        {boxes.length > 0 && (
          <div className="grid grid-cols-2 gap-4">
            {boxes.map((d) => (
              <div key={String(d.key)} className={d.half ? "min-w-0" : "col-span-2 min-w-0"}>
                <Label text={d.label} hint={d.hint}>
                  {d.area ? (
                    <textarea className={`${inputClass} font-mono`} rows={4} spellCheck={false} value={String(body[d.key] ?? "")} onChange={(e) => set(d.key, e.target.value)} />
                  ) : d.secret ? (
                    <SecretInput label={d.label} start={!id} inputMode={d.mode} value={String(body[d.key] ?? "")} onChange={(e) => set(d.key, e.target.value)} />
                  ) : (
                    <input className={inputClass} type={d.type ?? "text"} inputMode={d.mode} autoComplete="off" value={String(body[d.key] ?? "")} onChange={(e) => set(d.key, e.target.value)} />
                  )}
                </Label>
              </div>
            ))}
          </div>
        )}
        {body.kind === "wifi" && (
          <Label text="Security">
            <select className={inputClass} value={body.wifiSecurity ?? "WPA"} onChange={(e) => set("wifiSecurity", e.target.value)}>
              <option value="WPA">WPA, WPA2 or WPA3</option>
              <option value="WEP">WEP</option>
              <option value="nopass">None</option>
            </select>
          </Label>
        )}

        {(more || body.kind === "totp") && (login || body.kind === "totp") && (
          <div className="grid gap-2">
            <Label text="One-time code" hint="Scan the square the site shows, or paste its setup key.">
              <SecretInput
                label="Setup key"
                start={!initial.totp}
                value={otp}
                onPaste={(e) => {
                  const f = [...e.clipboardData.files].find((x) => x.type.startsWith("image/"));
                  if (f) void otpFromImage(f);
                }}
                onChange={(e) => applyOtp(e.target.value)}
              />
            </Label>
            <div className="flex flex-wrap gap-2">
              <Button small onClick={() => void scanQrFromCamera().then((t) => t && applyOtp(t))}><QrCode className="h-4 w-4" /> Scan it</Button>
              <label className="ui-btn ui-reach cursor-pointer" data-size="sm" data-variant="secondary">
                <ImageUp className="h-4 w-4" /> From a picture
                <input type="file" accept="image/*" className="sr-only" onChange={(e) => void otpFromImage(e.target.files?.[0])} />
              </label>
            </div>
          </div>
        )}
        {(more || body.kind !== "login") && (
          <Label text="Note">
            <textarea className={inputClass} rows={body.kind === "note" ? 8 : 3} value={body.notes ?? ""} onChange={(e) => set("notes", e.target.value)} />
          </Label>
        )}
        {login && !more && <Button kind="ghost" className="w-fit !-ml-2" onClick={() => setMore(true)}><Plus className="h-4 w-4" /> Add a code or a note</Button>}
        <ReminderFields body={body} onChange={(p) => set("expiryReminder", p)} />

        <div className="grid gap-4">
          <button type="button" className="ui-btn w-fit !-ml-2" data-variant="ghost" aria-expanded={finer} onClick={() => setFiner(!finer)}>
            <ChevronRight className={`h-4 w-4 transition-transform ${finer ? "rotate-90" : ""}`} /> More choices
          </button>
          {finer && (
            <div className="grid gap-4">
              {brand && <Label text="Brand"><input className={inputClass} autoComplete="off" value={body.cardBrand ?? ""} onChange={(e) => set("cardBrand", e.target.value)} /></Label>}
              {!id && vaults.length > 1 && (
                <Label text="Vault">
                  <select className={inputClass} value={target} onChange={(e) => setTarget(e.target.value)}>
                    {vaults.map((v) => <option key={v.id} value={v.id}>{v.kind === "personal" ? "Only mine" : v.displayName}</option>)}
                  </select>
                </Label>
              )}
              {login && (
                <>
                  <NewAliasButton urls={urls} itemId={id} onMade={(a) => { set("username", a.address); if (!id) setNewAlias(a.id); }} />
                  <Label text="Fill it in on" hint={itemMatch.hint}>
                    <select aria-label="How this login matches websites" data-testid="item-match" className={inputClass} value={itemMatch.value} onChange={(e) => set("match", e.target.value === "auto" ? undefined : (e.target.value as UrlMatch))}>
                      {ITEM_MATCHES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                    </select>
                  </Label>
                  {urls.filter((u) => u.url).map((u, i) => (
                    <Label key={i} text={`For ${u.url}`}>
                      <select aria-label={`How website ${i + 1} matches`} className={inputClass} value={u.match ?? ""} onChange={(e) => setUrlMatch(i, e.target.value as UrlMatch | "")}>
                        {URL_MATCHES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                      </select>
                    </Label>
                  ))}
                </>
              )}
              <div className="grid grid-cols-2 gap-4">
                <Label text={newFolder === null ? "Folder" : "New folder"}>
                  {newFolder === null ? (
                    <select className={inputClass} value={body.folderId ?? ""} onChange={(e) => (e.target.value === "new" ? setNewFolder("") : set("folderId", e.target.value || null))}>
                      <option value="">None</option>
                      {folders.map((f) => <option key={f.id} value={f.id}>{f.body.title}</option>)}
                      <option value="new">New folder…</option>
                    </select>
                  ) : (
                    <input className={inputClass} autoFocus maxLength={80} placeholder="Its name" value={newFolder} onChange={(e) => setNewFolder(e.target.value)} />
                  )}
                </Label>
                <Label text="Tags" hint="With commas between">
                  <TagsInput value={body.tags ?? []} onChange={(t) => set("tags", t)} />
                </Label>
              </div>
              <div className="grid gap-2">
                <span className="ui-small font-medium">Fields of your own</span>
                {fields.map((f, i) => (
                  <div key={i} className="grid grid-cols-[1fr_auto] gap-1">
                    <span className="flex min-w-0 gap-1">
                      <input aria-label={`Field ${i + 1} name`} className={inputClass} placeholder="Name" value={f.name} onChange={(e) => setField(i, { name: e.target.value })} />
                      <select aria-label={`Field ${i + 1} type`} className={`${inputClass} !w-auto`} value={f.type} onChange={(e) => setField(i, { type: e.target.value as CustomField["type"] })}>
                        <option value="text">Shown</option>
                        <option value="hidden">Hidden</option>
                        <option value="boolean">Yes or no</option>
                      </select>
                    </span>
                    <IconButton label={`Remove field ${i + 1}`} onClick={() => set("fields", fields.filter((_, n) => n !== i))}><Trash2 className="h-4 w-4" /></IconButton>
                    {f.type === "boolean" ? (
                      <select aria-label={`Field ${i + 1} value`} className={inputClass} value={f.value} onChange={(e) => setField(i, { value: e.target.value })}><option value="">Not said</option><option value="true">Yes</option><option value="false">No</option></select>
                    ) : f.type === "hidden" ? (
                      <SecretInput label={f.name || `Field ${i + 1}`} aria-label={`Field ${i + 1} value`} start={!id} placeholder="Value" value={f.value} onChange={(e) => setField(i, { value: e.target.value })} />
                    ) : (
                      <input aria-label={`Field ${i + 1} value`} className={inputClass} placeholder="Value" value={f.value} onChange={(e) => setField(i, { value: e.target.value })} />
                    )}
                  </div>
                ))}
                <Button small kind="ghost" className="w-fit" onClick={() => set("fields", [...fields, { name: "", value: "", type: "text" }])}><Plus className="h-4 w-4" /> Add a field</Button>
              </div>
              <div className="ui-list">
                <ToggleRow title="Ask for my vault password first" detail="Before it's shown, copied or filled in" checked={!!body.reprompt} onChange={(v) => set("reprompt", v)} />
                {login && <ToggleRow title="Fill in as soon as the page opens" detail="Only on this exact site, over https" checked={!!body.autofillOnLoad} onChange={(v) => set("autofillOnLoad", v)} />}
                {login && <ToggleRow title="Show the site's own icon" detail="Your server fetches it, and sees the site's name then" checked={!!body.icon} onChange={(v) => set("icon", v)} />}
              </div>
            </div>
          )}
        </div>

        {login && !id && !finer && body.title.trim() && !siteFrom(body.title).url && !urls.some((u) => u.url) && (
          <p className="ui-small -mt-2">
            To have it filled in for you, <button type="button" className="underline" onClick={() => setFiner(true)}>add its website</button>.
          </p>
        )}
        {error && <Callout kind="danger">{error}{error.includes("Bring in passwords") && <> <Button small onClick={() => { onClose(); go("transfer"); }}>Go there</Button></>}</Callout>}
        <Button kind="primary" type="submit" block busy={busy}>Save</Button>
      </form>
    </Modal>
  );
}

function blank(kind: ItemKind, title: string, usual: string, folderId?: string): ItemBody {
  const from = siteFrom(title);
  return newBody(kind, title, {
    ...(kind === "login" ? { username: usual, password: generateForSite(from.url ? hostOf(from.url) : null) } : {}),
    ...(folderId ? { folderId } : {}),
  });
}

function TagsInput({ value, onChange }: { value: string[]; onChange: (t: string[]) => void }) {
  const [text, setText] = useState(value.join(", "));
  return (
    <input
      className={inputClass}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value.split(",").map((t) => t.trim()).filter(Boolean));
      }}
    />
  );
}

