import { Check, Copy } from "lucide-react";
import { useState } from "react";

import type { AppSettingsPatch } from "@/api/admin";
import { confirm } from "@/components/shared/ConfirmDialog";
import { IconButton } from "@/components/shared/IconButton";
import { TextInput } from "@/components/shared/Field";
import { toast } from "@/store/toastStore";

import { More, Row, Rows, Switch } from "../parts";
import { SaveLine, Secret, useDraft, WithSettings, type ServerSettings } from "./form";

/** How everybody signs in. */
export function SigningIn() {
  return (
    <WithSettings>
      {(s) => (
        <>
          <Rows title="Two-step verification">
            <Switch
              at="require-two-step"
              title="Everybody needs a second step"
              detail="A code from an app, or by email, after the password."
              checked={s.now.mfa_required}
              disabled={s.busy}
              onChange={async (on) => {
                if (on && !(await confirm({ title: "Everybody needs a second step?", message: "Everyone without one, except you, is signed out now and sets it up at their next sign-in.", confirmLabel: "Turn on" }))) return;
                await s.save({ mfa_required: on });
              }}
            />
          </Rows>
          <Single {...s} />
        </>
      )}
    </WithSettings>
  );
}

/** One sign-in for many places (OIDC). */
function Single({ now, busy, save }: ServerSettings) {
  const [form, set, undo, changed] = useDraft({
    on: now.oidc_enabled,
    issuer: now.oidc_issuer ?? "",
    client: now.oidc_client_id ?? "",
    label: now.oidc_button_label ?? "",
    scopes: now.oidc_scopes ?? "",
    trust: now.oidc_trust_unverified_email,
    mfa: now.oidc_satisfies_mfa,
    secret: "",
    remove: false,
  });
  const [copied, setCopied] = useState(false);
  const back = `${window.location.origin}/api/auth/oidc/callback`;

  const keep = async () => {
    const patch: AppSettingsPatch = {};
    if (form.on !== now.oidc_enabled) patch.oidc_enabled = form.on;
    if (form.issuer.trim() !== (now.oidc_issuer ?? "")) patch.oidc_issuer = form.issuer.trim() || null;
    if (form.client.trim() !== (now.oidc_client_id ?? "")) patch.oidc_client_id = form.client.trim() || null;
    if (form.label.trim() !== (now.oidc_button_label ?? "")) patch.oidc_button_label = form.label.trim() || null;
    if (form.scopes.trim() !== (now.oidc_scopes ?? "")) patch.oidc_scopes = form.scopes.trim() || null;
    if (form.trust !== now.oidc_trust_unverified_email) patch.oidc_trust_unverified_email = form.trust;
    if (form.mfa !== now.oidc_satisfies_mfa) patch.oidc_satisfies_mfa = form.mfa;
    if (form.remove) patch.oidc_client_secret = "";
    else if (form.secret) patch.oidc_client_secret = form.secret;
    if (await save(patch)) {
      undo();
      toast.success("Saved");
    }
  };

  const line = (at: string, title: string, key: "issuer" | "client" | "label" | "scopes", placeholder: string) => (
    <Row at={at} title={title} under>
      <TextInput aria-label={title} autoComplete="off" value={form[key]} disabled={busy} placeholder={placeholder} onChange={(e) => set({ [key]: e.target.value })} />
    </Row>
  );

  return (
    <div className="flex flex-col gap-3">
      <Rows title="Single sign-on" hint="Sign in with an account people already have, at Google or your work. Only people you added here get in.">
        <Switch at="sso" title="Single sign-on" detail={now.oidc_configured ? "Set up" : "Fill in what is below first (OIDC)."} checked={form.on} onChange={(v) => set({ on: v })} disabled={busy} />
        {line("sso-issuer", "Address of the provider", "issuer", "https://accounts.google.com")}
        {line("sso-client", "Client ID", "client", "From your provider")}
        <Secret at="sso-secret" title="Client secret" kept={now.oidc_client_secret_set} value={form.secret} onChange={(v) => set({ secret: v })} remove={form.remove} onRemove={(v) => set({ remove: v, secret: "" })} busy={busy} placeholder="From your provider" />
        <Row at="sso-back" title="Address to give the provider" detail={<span className="break-all">{back}</span>}>
          <IconButton
            icon={copied ? Check : Copy}
            label={copied ? "Copied" : "Copy"}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(back);
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              } catch {
                toast.error("Couldn't copy it. Select it and copy it yourself.");
              }
            }}
          />
        </Row>
      </Rows>
      <More>
        <Rows>
          {line("sso-label", "Words on the button", "label", "Sign in with Google")}
          {line("sso-scopes", "Scopes", "scopes", "openid email profile")}
          <Switch at="sso-trust" title="Believe emails the provider didn't check" detail="Only for a provider that never says so (Azure AD). Anyone who can set an address there could otherwise come in as that person." checked={form.trust} onChange={(v) => set({ trust: v })} disabled={busy} />
          <Switch at="sso-mfa" title="It takes the place of the second step" detail="Only if your provider already asks for one." checked={form.mfa} onChange={(v) => set({ mfa: v })} disabled={busy} />
        </Rows>
      </More>
      <SaveLine changed={changed} busy={busy} onUndo={undo} onSave={() => void keep()} />
    </div>
  );
}
