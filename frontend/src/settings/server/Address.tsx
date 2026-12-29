import { useState } from "react";

import { adminApi, type AppSettingsPatch } from "@/api/admin";
import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { TextInput } from "@/components/shared/Field";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { More, Row, Rows, Switch, Words } from "../parts";
import { numberOf, SaveLine, Secret, useDraft, WithSettings, type ServerSettings } from "./form";

/** Where this Promptly is on the internet, and how it sends email. */
export function Address() {
  return (
    <WithSettings>
      {(s) => (
        <>
          <Rows title="Address">
            <Words
              at="public-address"
              title="Address of this Promptly"
              detail="The one people type from outside. It goes in invitations and links. Leave it empty if you only use it at home."
              wide
              type="url"
              placeholder="https://promptly.example.com"
              value={(s.now.public_origins ?? [])[0] ?? ""}
              disabled={s.busy}
              onSave={(v) => {
                if (v && !/^https?:\/\/.+/.test(v)) {
                  toast.error("It starts with https://");
                  return false;
                }
                return s.save({ public_origins: v ? [v] : [] });
              }}
            />
          </Rows>
          <Email {...s} />
        </>
      )}
    </WithSettings>
  );
}

function Email({ now, busy, save }: ServerSettings) {
  const [form, set, undo, changed] = useDraft({
    host: now.smtp_host ?? "",
    port: now.smtp_port == null ? "" : String(now.smtp_port),
    username: now.smtp_username ?? "",
    tls: now.smtp_use_tls,
    from: now.smtp_from_address ?? "",
    name: now.smtp_from_name ?? "",
    password: "",
    remove: false,
  });
  const [finding, setFinding] = useState(false);
  const [address, setAddress] = useState("");
  const [note, setNote] = useState("");
  const [testing, setTesting] = useState(false);
  const gmail = /@(gmail|googlemail)\.com$/i.test((address || form.from || form.username).trim());

  /** Mozilla's list knows the servers of most providers. ``over``: also what is already filled in. */
  const find = async (email: string, over = false) => {
    if (!email.includes("@")) return setNote(over ? "Type your email address first." : "");
    setFinding(true);
    setNote("");
    try {
      const got = await adminApi.emailAutoconfig(email.trim());
      if (!got.found) return over && setNote("Your provider isn't in the list. Fill it in below.");
      const port = got.port == null ? "" : String(got.port);
      set({
        host: (over && got.host) || form.host || got.host || "",
        port: (over && port) || form.port || port,
        username: form.username || got.username || email.trim(),
        from: form.from || email.trim(),
        ...(typeof got.use_tls === "boolean" ? { tls: got.use_tls } : {}),
      });
      setNote(got.note ?? "");
    } catch {
      if (over) setNote("Couldn't look it up. Fill it in below.");
    } finally {
      setFinding(false);
    }
  };

  const keep = async () => {
    const port = numberOf(form.port, { min: 1, max: 65535 });
    if (port === undefined) return void toast.error("The port is a number between 1 and 65535.");
    const patch: AppSettingsPatch = {};
    if (form.host !== (now.smtp_host ?? "")) patch.smtp_host = form.host.trim() || null;
    if (port !== (now.smtp_port ?? null)) patch.smtp_port = port;
    if (form.username !== (now.smtp_username ?? "")) patch.smtp_username = form.username.trim() || null;
    if (form.tls !== now.smtp_use_tls) patch.smtp_use_tls = form.tls;
    if (form.from !== (now.smtp_from_address ?? "")) patch.smtp_from_address = form.from.trim() || null;
    if (form.name !== (now.smtp_from_name ?? "")) patch.smtp_from_name = form.name.trim() || null;
    if (form.remove) patch.smtp_password = "";
    else if (form.password) patch.smtp_password = form.password;
    if (await save(patch)) {
      undo();
      toast.success("Saved");
    }
  };

  const test = async () => {
    setTesting(true);
    try {
      await adminApi.sendTestEmail();
      toast.success("Sent. Look in your inbox.");
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't send the test email."));
    } finally {
      setTesting(false);
    }
  };

  const line = (at: string, title: string, key: "host" | "port" | "username" | "from" | "name", more: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Row at={at} title={title}>
      <span className="set-input">
        <TextInput aria-label={title} autoComplete="off" value={form[key]} disabled={busy} onChange={(e) => set({ [key]: e.target.value })} {...more} />
      </span>
    </Row>
  );

  return (
    <div className="flex flex-col gap-3">
      <Rows title="Email it sends" hint={now.smtp_configured ? (now.smtp_password_set ? "Set up. Invitations, sign-in codes and reports go through it." : "Set up, but without a password.") : "Not set up yet. Invitations, sign-in codes and reports need it."}>
        <Row at="email-find" title="Your email address" detail="Promptly looks up the rest." under>
          <span className="flex w-full items-center gap-2">
            <TextInput type="email" aria-label="Your email address" value={address} disabled={busy || finding} placeholder="you@example.com" onChange={(e) => setAddress(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void find(address, true)} />
            <Button loading={finding} disabled={busy} onClick={() => void find([address, form.from, form.username].find((v) => v.includes("@")) ?? "", true)}>
              Look up
            </Button>
          </span>
          {note && (
            <span role="status" className="ui-small w-full">
              {note}
            </span>
          )}
          {gmail && (
            <span className="ui-small w-full">
              Gmail wants an{" "}
              <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer" className="underline">
                app password
              </a>{" "}
              here. Turn on two-step verification at Google first.
            </span>
          )}
        </Row>
        <Secret at="email-password" title="Password" kept={now.smtp_password_set} value={form.password} onChange={(v) => set({ password: v })} remove={form.remove} onRemove={(v) => set({ remove: v, password: "" })} busy={busy} />
        {line("email-name", "Name people see", "name", { placeholder: "Promptly" })}
      </Rows>
      <More label="Server, port and sender">
        <Rows>
          {line("email-host", "Server", "host", { placeholder: "smtp.example.com" })}
          {line("email-port", "Port", "port", { placeholder: "587", inputMode: "numeric" })}
          {line("email-username", "Username", "username", { onBlur: () => void find(form.username) })}
          {line("email-from", "Sent from", "from", { type: "email", placeholder: "promptly@example.com", onBlur: () => void find(form.from) })}
          <Switch at="email-tls" title="Encrypted connection" detail="Nearly every provider needs it (TLS)." checked={form.tls} onChange={(v) => set({ tls: v })} disabled={busy} />
        </Rows>
      </More>
      <SaveLine
        changed={changed}
        busy={busy}
        onUndo={undo}
        onSave={() => void keep()}
        extra={
          now.smtp_configured && (
            <Button size="sm" loading={testing} disabled={busy || changed} onClick={() => void test()}>
              Send a test to yourself
            </Button>
          )
        }
      />
      {changed && now.smtp_configured && <Callout tone="info">Save first, then test.</Callout>}
    </div>
  );
}
