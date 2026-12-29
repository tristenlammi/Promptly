import { useState, type FormEvent, type InputHTMLAttributes } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import { authApi } from "@/api/auth";
import { Door, DoorNote } from "@/components/account/Door";
import { Button } from "@/components/shared/Button";
import { TextInput, Field } from "@/components/shared/Field";
import { apiErrorMessage } from "@/utils/apiError";

/**
 * "Forgot password?" — an emailed, single-use, 30-minute link (R-191).
 * There used to be no way back in without an admin.
 */
export function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await authApi.forgotPassword(email.trim());
      setSent(true);
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't send that. Try again in a minute."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Door title="Reset your password">
      {sent ? (
        <p className="text-sm text-[var(--text-muted)]">
          If that address has an account, we've emailed a link to reset the
          password. It works once, for 30 minutes. No email? This server may not
          be set up to send any. Ask your administrator to reset it.
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <Entry label="Your email address" type="email" value={email} onChange={setEmail} autoComplete="email" />
          {error && <DoorNote>{error}</DoorNote>}
          <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={!email.trim()}>
            Email me a link
          </Button>
        </form>
      )}
      <p className="mt-4 text-center text-xs">
        <Link to="/login" className="font-medium underline decoration-[var(--border-strong)] underline-offset-2 underline-offset-2">
          Back to sign in
        </Link>
      </p>
    </Door>
  );
}

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) {
      setError("The two passwords don't match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await authApi.resetPassword(token, password);
      navigate("/login?signed_out=password_reset", { replace: true });
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't reset the password."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Door title="Choose a new password">
      {!token ? (
        <DoorNote>This link is incomplete. Open the link from the email again.</DoorNote>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <Entry label="New password" type="password" value={password} onChange={setPassword} autoComplete="new-password" />
          <Entry label="Confirm new password" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
          {error && <DoorNote>{error}</DoorNote>}
          <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={!password || !confirm}>
            Set password
          </Button>
        </form>
      )}
    </Door>
  );
}

function Entry({ label, onChange, ...rest }: { label: string; onChange: (v: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, "onChange">) {
  return (
    <Field label={label}>
      <TextInput {...rest} required onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}
