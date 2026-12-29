import { AlertCircle, ChevronDown, Pencil, Plus } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Field, Select, TextInput } from "@/components/shared/Field";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { mailApi, type MailAccount, type ServerSettings } from "./api";

/** The first one is what you get: not the app's own orange, which means "unread" beside it. */
export const BOX_COLOURS = ["#4F7FE0", "#2F9E6E", "#8E6FB5", "#C9A227", "#C2668A", "#3E95A0", "#D97757"];

export function Colours({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2.5" role="radiogroup" aria-label="Colour">
      {BOX_COLOURS.map((c) => <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={c} onClick={() => onChange(c)} style={{ backgroundColor: c }} className={`ui-reach h-8 w-8 rounded-full ${value === c ? "ring-2 ring-[var(--text)] ring-offset-2 ring-offset-[var(--over)]" : ""}`} />)}
    </div>
  );
}

/** The mailboxes you've connected, in the settings. */
export function Mailboxes({ accounts, onAdd, onEdit }: { accounts: MailAccount[]; onAdd: () => void; onEdit: (a: MailAccount) => void }) {
  return (
    <div className="em-boxlist">
      {accounts.map((a) => (
        <button key={a.id} type="button" onClick={() => onEdit(a)}>
          <i aria-hidden style={{ background: a.color }} />
          <span><b>{accounts.length > 1 || a.name ? a.short : a.email}</b>{(accounts.length > 1 || a.name) && a.short !== a.email && <small className="truncate">{a.email}</small>}{a.status === "error" && <small>{a.status_detail || "This mailbox needs a look."}</small>}</span>
          {a.status === "error" ? <AlertCircle size={18} className="text-[var(--danger-ink)]" aria-label="Has a problem" /> : <Pencil size={16} aria-hidden />}
        </button>
      ))}
      <button type="button" onClick={onAdd}><Plus size={18} aria-hidden /><span>Add a mailbox</span></button>
    </div>
  );
}

const BLANK_IMAP: ServerSettings = { host: "", port: 993, security: "ssl" };
const BLANK_SMTP: ServerSettings = { host: "", port: 465, security: "ssl" };

function ServerFields({ label, value, onChange }: { label: string; value: ServerSettings; onChange: (v: ServerSettings) => void }) {
  return (
    <fieldset className="grid gap-1">
      <legend className="ui-small font-medium">{label}</legend>
      <div className="flex gap-2">
        <TextInput value={value.host} onChange={(e) => onChange({ ...value, host: e.target.value.trim() })} placeholder="mail.example.com" aria-label={`${label} server`} className="min-w-0 flex-1" />
        <TextInput value={value.port} onChange={(e) => onChange({ ...value, port: Number(e.target.value) || 0 })} inputMode="numeric" aria-label={`${label} port`} className="!w-16" />
        <Select value={value.security} onChange={(e) => onChange({ ...value, security: e.target.value as ServerSettings["security"] })} aria-label={`${label} security`} className="!w-28">
          <option value="ssl">SSL/TLS</option>
          <option value="starttls">STARTTLS</option>
        </Select>
      </div>
    </fieldset>
  );
}

/** Add a mailbox: email and password, and we fill in the rest when we can. */
export function AccountSheet({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [colour, setColour] = useState(BOX_COLOURS[0]);
  const [imap, setImap] = useState(BLANK_IMAP);
  const [smtp, setSmtp] = useState(BLANK_SMTP);
  const [provider, setProvider] = useState("generic");
  const [note, setNote] = useState<string | null>(null);
  const [known, setKnown] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [guessed, setGuessed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [certificate, setCertificate] = useState<{ message: string; fingerprint: string } | null>(null);
  const [pin, setPin] = useState("");

  const lookUp = async () => {
    if (!email.includes("@")) return;
    const found = await mailApi.setup(email).catch(() => null);
    if (found?.known && found.imap && found.smtp) {
      setImap(found.imap);
      setSmtp(found.smtp);
      setProvider(found.provider ?? "generic");
      setNote(found.note ?? null);
      setKnown(true);
      setGuessed(false);
      setAdvanced(false);
    } else if (found?.note) {
      setKnown(false);
      setProvider("generic");
      setNote(found.note);
      setAdvanced(Boolean(found.imap));
      if (found.imap) setImap(found.imap);
      if (found.smtp) setSmtp(found.smtp);
    } else {
      setKnown(false);
      setNote(null);
      setProvider("generic");
      setGuessed(true);
      setAdvanced(true);
      const domain = email.split("@")[1];
      setImap((v) => (v.host ? v : { ...v, host: `imap.${domain}` }));
      setSmtp((v) => (v.host ? v : { ...v, host: `smtp.${domain}` }));
    }
  };

  const save = async (agreed = pin) => {
    setBusy(true);
    setProblem(null);
    setCertificate(null);
    try {
      await mailApi.addAccount({
        email, password, display_name: name, color: colour, provider, cert_pin: agreed,
        imap_host: imap.host, imap_port: imap.port, imap_security: imap.security,
        smtp_host: smtp.host, smtp_port: smtp.port, smtp_security: smtp.security,
      });
      toast.success("Connected. Your mail is on its way.");
      onSaved();
    } catch (e) {
      const detail = (e as { response?: { data?: { detail?: { message?: string; fingerprint?: string } } } }).response?.data?.detail;
      if (detail?.fingerprint) setCertificate({ message: detail.message ?? "", fingerprint: detail.fingerprint });
      else setProblem(apiErrorMessage(e, "Couldn't connect to that mailbox."));
      setBusy(false);
    }
  };

  const ready = !!email && !!password && !!imap.host && !!smtp.host;
  return (
    <Dialog open onClose={onClose} title="Add a mailbox" size="sm" dismissible={!busy}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!ready} onClick={() => void save()}>{busy ? "Connecting…" : "Connect"}</Button></>}
    >
      <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void save(); }}>
        <Field label="Your email address"><TextInput autoFocus type="email" value={email} onChange={(e) => setEmail(e.target.value.trim())} onBlur={() => void lookUp()} placeholder="you@example.com" autoComplete="off" /></Field>
        {note && <p className="rounded-xl bg-[var(--inset)] p-3 text-sm">{note}</p>}
        {guessed && !note && <p className="rounded-xl bg-[var(--inset)] p-3 text-sm">Promptly doesn't know this provider yet, so it made its best guess under More details. If it won't connect, look for "mail app settings" on your provider's help page.</p>}
        <Field label={known ? "App password" : "Password"}><TextInput type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></Field>
        <Field label="Your name, as people will see it"><TextInput value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></Field>
        <Colours value={colour} onChange={setColour} />
        <button type="button" onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced} className="inline-flex min-h-10 items-center gap-1 justify-self-start text-sm text-[var(--text-muted)]">More details<ChevronDown size={16} className={`transition-transform ${advanced ? "rotate-180" : ""}`} /></button>
        {advanced && (
          <div className="grid gap-3">
            <ServerFields label="Mail coming in (IMAP)" value={imap} onChange={setImap} />
            <ServerFields label="Mail going out (SMTP)" value={smtp} onChange={setSmtp} />
          </div>
        )}
        {problem && (
          <div role="alert" className="grid gap-1">
            <p className="text-sm text-[var(--danger-ink)]">{problem}</p>
            <p className="ui-small">{known ? "Check the password first. Some providers want an app password, made just for this, instead of your usual one." : "Check the password first. If that's right, open More details and compare them with your provider's help page."}</p>
          </div>
        )}
        {certificate && (
          <div role="alert" className="grid gap-2 rounded-xl bg-[var(--inset)] p-3 text-sm">
            <p>{certificate.message}</p>
            <p className="break-all font-mono text-xs text-[var(--text-muted)]">{certificate.fingerprint.match(/.{1,2}/g)?.join(":")}</p>
            <Button type="button" onClick={() => { setPin(certificate.fingerprint); void save(certificate.fingerprint); }}>Trust this certificate</Button>
          </div>
        )}
        <p className="ui-small">Your password is kept encrypted on your own server. Your mail stays in your mailbox too.</p>
      </form>
    </Dialog>
  );
}
