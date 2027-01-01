import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, KeyRound, ShieldAlert, Smartphone } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";

import { appPasswordsApi, type AppPassword, type AppPasswordCreated, type AppPasswordScope } from "@/api/appPasswords";
import { authApi, type SecurityEvent } from "@/api/auth";
import { apiClient } from "@/api/client";
import { mfaApi } from "@/api/mfa";
import type { MfaStatus, MfaTrustedDevice } from "@/api/types";
import { ChangePasswordPanel } from "@/components/account/ChangePasswordPanel";
import { MyEmailRow } from "@/components/account/MyEmail";
import { DeviceGuide } from "@/components/account/DeviceGuide";
import { PrivacyStatementPanel } from "@/components/account/PrivacyStatementPanel";
import { formatRelativeTime } from "@/components/files/helpers";
import { BackupCodesPanel } from "@/components/mfa/BackupCodesPanel";
import { EnrollmentWizard } from "@/components/mfa/EnrollmentWizard";
import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { CheckRow } from "@/components/shared/CheckRow";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Dialog } from "@/components/shared/Dialog";
import { Field, TextInput } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { List, ListRow } from "@/components/shared/ListRow";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { ToggleRow } from "@/components/shared/Toggle";
import { usePasswordPolicy } from "@/hooks/usePasswordPolicy";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { device } from "./device";
import { Go, More, Row, Rows } from "./parts";

const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" }) : "");
const said = (e: unknown, words = "That didn't work. Try again.") => void toast.error(apiErrorMessage(e, words));

/** Your password, the second step, and who is signed in. */
export function Safe() {
  const [changing, setChanging] = useState(false);
  // Shown only at this address: it isn't put in front of people (the owner's choice).
  const statement = useLocation().hash === "#privacy-statement";
  return (
    <>
      {statement && <PrivacyStatementPanel />}
      <Rows title="Signing in">
        <Row at="password" title="Password">
          <Button size="sm" onClick={() => setChanging(true)}>
            Change
          </Button>
        </Row>
        <MyEmailRow />
        <TwoStep />
        <Row at="sign-out-everywhere" title="Sign out on every device" detail="For a lost phone, or a computer that isn't yours.">
          <SignOutEverywhere />
        </Row>
      </Rows>
      <Trusted />
      <Rows title="Your vault">
        <Go at="vault" to="/passwords" title="Saved passwords" detail="Kept apart, and closed to everyone but you" />
      </Rows>
      <Dialog open={changing} onClose={() => setChanging(false)} title="Change your password" size="sm">
        <ChangePasswordPanel onChanged={() => setChanging(false)} />
      </Dialog>
    </>
  );
}

function SignOutEverywhere() {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    const ok = await confirm({ title: "Sign out on every device?", message: "Every browser and app is signed out, this one too.", confirmLabel: "Sign out everywhere", danger: true });
    if (!ok) return;
    setBusy(true);
    try {
      await authApi.logoutEverywhere();
      const { resetToLogin } = await import("@/lib/session");
      resetToLogin("everywhere");
    } catch (e) {
      said(e, "Couldn't sign out everywhere.");
      setBusy(false);
    }
  };
  return (
    <Button size="sm" loading={busy} onClick={() => void run()}>
      Sign out
    </Button>
  );
}

const MFA = ["mfa", "status"];
const TRUSTED = ["mfa", "trusted"];

/** A code after the password. */
function TwoStep() {
  const qc = useQueryClient();
  const email = useAuthStore((s) => s.user?.email);
  const { data: mfa, isError } = useQuery({ queryKey: MFA, queryFn: mfaApi.status });
  const [open, setOpen] = useState<"on" | "off" | "codes" | null>(null);
  const again = () => qc.invalidateQueries({ queryKey: ["mfa"] });
  const left = mfa?.backup_codes_remaining ?? 0;
  return (
    <>
      <Row
        at="two-step"
        title="Two-step verification"
        detail={
          isError
            ? "Couldn't load this. Try again in a moment."
            : mfa?.enrolled
              ? `On since ${day(mfa.enrolled_at)}, with ${mfa.method === "totp" ? "an app on your phone" : "a code by email"}.`
              : "A code after your password, so a stolen password isn't enough."
        }
      >
        {mfa && (
          <Button size="sm" variant={mfa.enrolled ? "secondary" : "primary"} onClick={() => setOpen(mfa.enrolled ? "off" : "on")}>
            {mfa.enrolled ? "Turn off" : "Turn on"}
          </Button>
        )}
      </Row>
      {mfa?.enrolled && (
        <Row at="backup-codes" title="Backup codes" detail={`${left} left, for when you don't have your phone.`}>
          <Button size="sm" onClick={() => setOpen("codes")}>
            Make new ones
          </Button>
        </Row>
      )}
      <Dialog open={open === "on"} onClose={() => setOpen(null)} title="Turn on two-step verification">
        <EnrollmentWizard
          api={{ beginTotp: mfaApi.beginTotp, verifyTotp: mfaApi.verifyTotp, beginEmail: mfaApi.beginEmail, verifyEmail: mfaApi.verifyEmail }}
          defaultEmail={email}
          heading="How do you want to get the code?"
          subheading="You're asked for one at every sign-in."
          onComplete={async () => {
            setOpen(null);
            await again();
          }}
          onCancel={() => setOpen(null)}
        />
      </Dialog>
      <TurnOff mfa={mfa} open={open === "off"} onClose={() => setOpen(null)} />
      <NewCodes
        open={open === "codes"}
        onClose={() => {
          setOpen(null);
          void again();
        }}
      />
    </>
  );
}

function TurnOff({ mfa, open, onClose }: { mfa?: MfaStatus; open: boolean; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const off = useMutation({
    mutationFn: () => mfaApi.disable(password, code.trim()),
    // It signs out every device, this one too: say so, not a bare sign-in page.
    onSuccess: () => {
      onClose();
      void import("@/lib/session").then((m) => m.resetToLogin("mfa_disabled"));
    },
    onError: (e) => setError(apiErrorMessage(e, "That didn't work.")),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      title="Turn off two-step verification?"
      description="Only your password then keeps your account safe. You are signed out on every device."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={off.isPending} disabled={!password.trim() || !code.trim()} onClick={() => off.mutate()}>
            Turn off
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Current password">
          <TextInput type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label={mfa?.method === "email" ? "Code from your email, or a backup code" : "Code from the app, or a backup code"} error={error}>
          <TextInput autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

function NewCodes({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const make = useMutation({
    mutationFn: () => mfaApi.regenerateBackupCodes(password),
    onSuccess: (r) => setCodes(r.codes),
    onError: (e) => setError(apiErrorMessage(e, "That didn't work.")),
  });
  const close = () => {
    setPassword("");
    setError(null);
    setCodes(null);
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      size="sm"
      dismissible={!codes}
      title={codes ? "Your new backup codes" : "Make new backup codes?"}
      description={codes ? "Keep them somewhere safe. They aren't shown again." : "The old ones stop working."}
      footer={
        codes ? (
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button variant="primary" loading={make.isPending} disabled={!password.trim()} onClick={() => make.mutate()}>
              Make new ones
            </Button>
          </>
        )
      }
    >
      {codes ? (
        <BackupCodesPanel codes={codes} />
      ) : (
        <Field label="Current password" error={error}>
          <TextInput type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
      )}
    </Dialog>
  );
}

/** Devices that skip the code for a while. */
function Trusted() {
  const qc = useQueryClient();
  const days = usePasswordPolicy().trusted_device_days;
  const { data: mfa } = useQuery({ queryKey: MFA, queryFn: mfaApi.status });
  const { data: devices = [] } = useQuery<MfaTrustedDevice[]>({ queryKey: TRUSTED, queryFn: mfaApi.listTrustedDevices, enabled: !!mfa?.enrolled });
  const forget = async (id?: string) => {
    try {
      await (id ? mfaApi.revokeTrustedDevice(id) : mfaApi.revokeAllTrustedDevices());
      await qc.invalidateQueries({ queryKey: TRUSTED });
    } catch (e) {
      said(e);
    }
  };
  if (!mfa?.enrolled) return null;
  return (
    <Rows
      title="Devices that skip the code"
      hint={`For ${days} days after you ticked "Remember this device".`}
      action={
        devices.length > 1 && (
          <Button size="sm" variant="ghost" onClick={() => void forget()}>
            Forget all
          </Button>
        )
      }
    >
      {devices.length === 0 && <Row at="trusted-devices" title={<span className="font-normal text-[var(--text-muted)]">None</span>} />}
      {devices.map((d, i) => (
        <div key={d.id} id={i ? undefined : "set-trusted-devices"}>
          <ListRow
            title={device(d.label) || "Unknown device"}
            subtitle={[d.ip, `until ${day(d.expires_at)}`, d.last_used_at && `last used ${day(d.last_used_at)}`].filter(Boolean).join(", ")}
            action={
              <Button size="sm" variant="ghost" onClick={() => void forget(d.id)}>
                Forget
              </Button>
            }
          />
        </div>
      ))}
    </Rows>
  );
}

/* ---- phones, computers and apps ---- */

/** What a new app password may do (a phone linked with the Promptly app gets
 *  a set of its own: the map, the assistant, widgets, health). */
type CreateScope = "dav:read" | "dav:write" | "dav:delete" | "upload";
const MAY: [CreateScope, string][] = [
  ["dav:read", "See and download files"],
  ["dav:write", "Add and change files"],
  ["dav:delete", "Delete files here when they're deleted there"],
  ["upload", "Send big files"],
];
const SHORT: Record<AppPasswordScope, string> = {
  "dav:read": "sees files",
  "dav:write": "adds and changes",
  "dav:delete": "deletes",
  upload: "big files",
  maps: "maps",
  assistant: "phone assistant",
  widgets: "widgets",
  health: "brings readings to Health",
};
const isPhone = (scopes: AppPasswordScope[]) => scopes.includes("assistant") || scopes.includes("widgets") || scopes.includes("health");
const APPS = ["app-passwords"];

export function Devices() {
  const qc = useQueryClient();
  const { data: devices = [], isLoading } = useQuery({ queryKey: APPS, queryFn: appPasswordsApi.list });
  const [adding, setAdding] = useState(false);
  const [made, setMade] = useState<AppPasswordCreated | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const again = () => void qc.invalidateQueries({ queryKey: APPS });
  const scopes = useMutation({ mutationFn: ({ id, next }: { id: string; next: AppPasswordScope[] }) => appPasswordsApi.update(id, next), onSuccess: again, onError: (e) => said(e, "Couldn't change it.") });
  const remove = async (d: AppPassword) => {
    const ok = await confirm({ title: `Disconnect ${d.name}?`, message: "It is signed out at once. To use it again it needs a new app password.", confirmLabel: "Disconnect", danger: true });
    if (!ok) return;
    try {
      await appPasswordsApi.revoke(d.id);
      again();
    } catch (e) {
      said(e, "Couldn't disconnect it.");
    }
  };
  const chosen = devices.find((d) => d.id === open);
  const turn = (d: AppPassword, scope: AppPasswordScope, on: boolean) => scopes.mutate({ id: d.id, next: on ? [...d.scopes, scope] : d.scopes.filter((s) => s !== scope) });

  return (
    <>
      <Rows
        title="Connected"
        hint="Each has a password of its own, so one can go without the others."
        action={
          <Button size="sm" onClick={() => setAdding(true)}>
            Add
          </Button>
        }
      >
        {isLoading && <SkeletonRows count={2} label="Loading" />}
        {!isLoading && !devices.length && <Row at="app-passwords" title={<span className="font-normal text-[var(--text-muted)]">Nothing is connected</span>} />}
        {devices.map((d, i) => (
          <div key={d.id} id={i ? undefined : "set-app-passwords"}>
            <ListRow
              leading={isPhone(d.scopes) ? <Smartphone className="h-5 w-5" /> : <KeyRound className="h-5 w-5" />}
              title={d.name}
              subtitle={d.last_used_at ? `Last used ${formatRelativeTime(d.last_used_at)}` : "Not used yet"}
              onClick={() => setOpen(d.id)}
            />
          </div>
        ))}
      </Rows>
      <VaultDevices />
      <More label="How to connect a phone or a computer">
        <DeviceGuide />
      </More>

      <Dialog
        open={!!chosen}
        onClose={() => setOpen(null)}
        title={chosen?.name}
        size="sm"
        footer={
          chosen && (
            <Button
              variant="danger"
              onClick={() => {
                setOpen(null);
                void remove(chosen);
              }}
            >
              Disconnect
            </Button>
          )
        }
      >
        {chosen && (
          <div className="flex flex-col gap-4">
            <p className="ui-small">
              {chosen.last_used_at ? `Last used ${formatRelativeTime(chosen.last_used_at)}${chosen.last_used_ip ? `, from ${chosen.last_used_ip}` : ""}. ` : "Not used yet. "}
              It {chosen.scopes.map((s) => SHORT[s] ?? s).join(", ")}. Its password starts with <span className="font-mono">{chosen.hint}</span>.
            </p>
            {(chosen.scopes.includes("dav:write") || isPhone(chosen.scopes)) && (
              <List label="What it may do">
                {chosen.scopes.includes("dav:write") && (
                  <ToggleRow
                    title="Deleting there deletes here too"
                    detail="Off is best for a phone's photos: make room there, keep them here."
                    checked={chosen.scopes.includes("dav:delete")}
                    disabled={scopes.isPending}
                    onChange={(on) => turn(chosen, "dav:delete", on)}
                  />
                )}
                {isPhone(chosen.scopes) && (
                  <ToggleRow
                    title="Widgets on the home screen"
                    detail="Your calendar and tasks can then be read on the unlocked phone."
                    checked={chosen.scopes.includes("widgets")}
                    disabled={scopes.isPending}
                    onChange={(on) => turn(chosen, "widgets", on)}
                  />
                )}
                {isPhone(chosen.scopes) && (
                  <ToggleRow
                    title="Bring readings to Health"
                    detail="Steps, sleep and the like, from this phone and its watch. Only you see them."
                    checked={chosen.scopes.includes("health")}
                    disabled={scopes.isPending}
                    onChange={(on) => turn(chosen, "health", on)}
                  />
                )}
              </List>
            )}
          </div>
        )}
      </Dialog>
      <AddDevice
        open={adding}
        onClose={() => setAdding(false)}
        onMade={(m) => {
          setAdding(false);
          setMade(m);
          again();
        }}
      />
      <Dialog
        open={!!made}
        onClose={() => setMade(null)}
        dismissible={false}
        title={made ? `${made.name} is ready` : ""}
        description="Copy the password now. It isn't shown again."
        footer={
          <Button variant="primary" onClick={() => setMade(null)}>
            Done
          </Button>
        }
      >
        {made && (
          <List label="What the app asks for">
            <CopyRow label="Server (WebDAV)" value={`${window.location.origin}/dav/`} />
            <CopyRow label="Username" value={made.username} />
            <CopyRow label="Password" value={made.password} />
          </List>
        )}
      </Dialog>
    </>
  );
}

function AddDevice({ open, onClose, onMade }: { open: boolean; onClose: () => void; onMade: (m: AppPasswordCreated) => void }) {
  const [name, setName] = useState("");
  const [may, setMay] = useState<CreateScope[]>(["dav:read", "dav:write"]);
  const create = useMutation({
    mutationFn: () => appPasswordsApi.create(name.trim(), may),
    onSuccess: (m) => {
      setName("");
      onMade(m);
    },
    onError: (e) => said(e, "Couldn't add it."),
  });
  const go = () => name.trim() && may.length && create.mutate();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Connect a phone or an app"
      description="For apps that keep files or photos in step, such as PhotoSync, FolderSync or Finder."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={create.isPending} disabled={!name.trim() || !may.length} onClick={go}>
            Make its password
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        <Field label="Name">
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Sam's phone" maxLength={80} />
        </Field>
        <div>
          <p className="ui-small mb-1 font-medium">It may</p>
          {MAY.map(([scope, words]) => (
            <CheckRow key={scope} plain title={words} done={may.includes(scope)} onChange={(on) => setMay((now) => (on ? [...now, scope] : now.filter((s) => s !== scope)))} />
          ))}
        </div>
      </form>
    </Dialog>
  );
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <ListRow
      title={
        <code aria-label={label} className="font-mono text-[length:var(--t-body)] font-normal">
          {value}
        </code>
      }
      subtitle={label}
      action={
        <IconButton
          label={`Copy ${label.toLowerCase()}`}
          icon={copied ? Check : Copy}
          onClick={() =>
            void navigator.clipboard?.writeText(value).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            })
          }
        />
      }
    />
  );
}

type VaultDevice = { id: string; name: string; platform: string; scopes: string[]; last_seen_at: string | null; created_at: string };
const VAULT = ["passwords", "devices"];

/** Which browsers and apps reach the vault. Nothing here reads the vault itself. */
function VaultDevices() {
  const qc = useQueryClient();
  const { data: devices = [] } = useQuery({ queryKey: VAULT, queryFn: async () => (await apiClient.get<VaultDevice[]>("/passwords/devices")).data, retry: false });
  const cut = useMutation({
    mutationFn: async (id: string) => apiClient.delete(`/passwords/devices/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: VAULT }),
    onError: (e) => said(e),
  });
  if (!devices.length) return null;
  return (
    <Rows title="Connected to your vault" hint="Cut off, a device gets nothing new. What it has stays locked with your vault password.">
      {devices.map((d, i) => (
        <div key={d.id} id={i ? undefined : "set-vault-devices"}>
          <ListRow
            title={d.name}
            subtitle={d.last_seen_at ? `Last used ${formatRelativeTime(d.last_seen_at)}` : "Not used yet"}
            action={
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Cut off ${d.name}`}
                onClick={async () => {
                  if (await confirm({ title: `Cut off ${d.name}?`, message: "It stops keeping up with your vault at once.", confirmLabel: "Cut off", danger: true })) cut.mutate(d.id);
                }}
              >
                Cut off
              </Button>
            }
          />
        </div>
      ))}
    </Rows>
  );
}

/* ---- what happened ---- */

const PAGE = 30;
const WORDS: Record<string, string> = {
  login_fail: "Someone typed a wrong password",
  lockout: "Locked after too many wrong passwords",
  unlock: "Account unlocked",
  disable: "Account turned off",
  enable: "Account turned back on",
  logout: "Signed out",
  force_logout_all: "Signed out on every device",
  password_reset_requested: "Password reset link emailed",
  mfa_enrolled: "Two-step verification turned on",
  mfa_fail: "Someone typed a wrong sign-in code",
  mfa_reset: "Two-step verification turned off",
  mfa_backup_used: "Signed in with a backup code",
  mfa_device_trusted: "A device was remembered for sign-in",
  mfa_device_revoked: "A remembered device was forgotten",
  app_password_created: "App password made",
  app_password_revoked: "App password removed",
  computer_linked: "A computer was allowed to answer your chats",
  computer_unlinked: "A computer that answers your chats was removed",
  user_created: "Account made",
  role_changed: "Role changed",
  email_changed: "Email address changed",
  sso_linked: "Single sign-on linked to your account",
  back_in_link_made: "A link to choose a new password was made for you",
  back_in_link_used: "That link was used",
};

function what(e: SecurityEvent): string {
  if (e.kind === "login_success") return e.via === "awaiting_mfa" ? "Signed in with single sign-on, then asked for a code" : e.via === "sso" ? "Signed in with single sign-on" : "Signed in";
  if (e.kind === "password_change") return e.via === "reset_link" ? "Password changed with a reset link" : e.via === "back_in_link" ? "Password changed with an administrator's link" : e.via === "other_device" ? "Password changed, with a yes from another device" : "Password changed";
  if (e.kind === "back_in_answered") return e.via === "yes" ? "You let another device in without the password" : "You didn't let another device in";
  if (e.kind === "email_changed" && e.via === "own") return "You changed your email address";
  if (e.kind === "password_reset_by_admin") return e.via === "edit" ? "Password set to a temporary one" : "Password reset to a temporary one";
  return WORDS[e.kind] ?? e.kind.replace(/_/g, " ");
}

/** Sign-ins and changes to this account. What an admin changed says so. */
export function Activity() {
  const [rows, setRows] = useState<SecurityEvent[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReactNode>(null);
  const load = useCallback(async (before?: string) => {
    setBusy(true);
    setError(null);
    try {
      const page = await authApi.securityEvents(before);
      setRows((had) => (before && had ? [...had, ...page] : page));
      setMore(page.length >= PAGE);
    } catch (e) {
      setError(apiErrorMessage(e, "Couldn't load this."));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => void load(), [load]);
  return (
    <div id="recent-activity" className="flex flex-col gap-4">
      {error && (
        <Callout tone="danger">
          {error}{" "}
          <Button size="sm" variant="ghost" onClick={() => void load()}>
            Try again
          </Button>
        </Callout>
      )}
      {!rows && !error && <SkeletonRows count={6} label="Loading" />}
      {!!rows?.length && (
        <List label="Recent activity">
          {rows.map((e) => (
            <ListRow
              key={e.id}
              title={what(e)}
              subtitle={
                e.by_admin ? (
                  <span className="inline-flex items-center gap-1 text-[var(--warning-ink)]">
                    <ShieldAlert className="h-3.5 w-3.5" aria-hidden /> By your administrator{e.admin_name ? ` (${e.admin_name})` : ""}
                  </span>
                ) : (
                  [device(e.user_agent), e.ip].filter(Boolean).join(", ") || undefined
                )
              }
              trailing={<time dateTime={e.at}>{new Date(e.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>}
            />
          ))}
        </List>
      )}
      {rows?.length === 0 && <p className="ui-small px-1">Nothing yet.</p>}
      {more && rows && (
        <Button className="self-start" loading={busy} onClick={() => void load(rows[rows.length - 1].at)}>
          Show older
        </Button>
      )}
    </div>
  );
}
