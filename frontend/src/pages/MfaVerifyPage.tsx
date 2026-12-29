import { Door, DoorNote } from "@/components/account/Door";
import { CheckRow } from "@/components/shared/CheckRow";
import { TextInput } from "@/components/shared/Field";
import { peekReturnTo } from "@/lib/returnTo";
import { usePasswordPolicy } from "@/hooks/usePasswordPolicy";
import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";

import { mfaApi } from "@/api/mfa";
import { apiErrorMessage } from "@/utils/apiError";
import { Button } from "@/components/shared/Button";
import { useAuthStore } from "@/store/authStore";

/** Login challenge — second-factor screen reached after a password OK. */
export function MfaVerifyPage() {
  const trustedDays = usePasswordPolicy().trusted_device_days;
  const pendingMfa = useAuthStore((s) => s.pendingMfa);
  const loginSuccess = useAuthStore((s) => s.loginSuccess);
  const clear = useAuthStore((s) => s.clear);
  const navigate = useNavigate();

  // ``useBackup`` toggles the input from method-specific (TOTP digits
  // or email OTP) to the longer XXXX-XXXX backup-code field. Surfaced
  // as a small text link below the main input rather than as a tab,
  // because the path is meant to feel like an escape hatch, not a
  // first-class option.
  const [useBackup, setUseBackup] = useState(false);
  const [code, setCode] = useState("");
  const [trustDevice, setTrustDevice] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  const [resendInfo, setResendInfo] = useState<string | null>(null);

  // Send the initial email OTP if we landed here for an email-method
  // user and the backend's best-effort send during /auth/login failed
  // (or, more usefully, as a manual "didn't get it?" trigger).
  // We only auto-trigger on the "Resend" button to avoid silently
  // burning the per-user cooldown on every refresh.

  // Bounce the user back to the login screen if the challenge token
  // expired or they refreshed the tab and lost it.
  useEffect(() => {
    if (!pendingMfa || pendingMfa.kind !== "challenge") return;
    const remaining = pendingMfa.expiresAt - Date.now();
    if (remaining <= 0) {
      clear();
      navigate("/login", { replace: true });
      return;
    }
    const t = setTimeout(() => {
      clear();
      navigate("/login", { replace: true });
    }, remaining);
    return () => clearTimeout(t);
  }, [pendingMfa, clear, navigate]);

  if (!pendingMfa || pendingMfa.kind !== "challenge") {
    return <Navigate to="/login" replace />;
  }

  const isEmail = pendingMfa.method === "email";
  const isTotp = pendingMfa.method === "totp";

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    const trimmed = code.trim();
    try {
      const body: Parameters<typeof mfaApi.verifyChallenge>[1] = {
        trust_device: trustDevice,
      };
      if (useBackup) body.backup_code = trimmed;
      else if (isTotp) body.totp_code = trimmed;
      else body.email_code = trimmed;

      const res = await mfaApi.verifyChallenge(pendingMfa.token, body);
      loginSuccess(res.user, res.access_token);
      navigate(peekReturnTo("/today"), { replace: true });
    } catch (err) {
      setError(apiErrorMessage(err, "Verification failed. Please try again."));
    } finally {
      setLoading(false);
    }
  };

  const onResend = async () => {
    if (!isEmail) return;
    setResending(true);
    setResendInfo(null);
    setError(null);
    try {
      const res = await mfaApi.sendEmailOtpForChallenge(pendingMfa.token);
      setResendInfo(`Code sent to ${res.email_hint}.`);
    } catch (err) {
      setError(apiErrorMessage(err, "Could not resend code."));
    } finally {
      setResending(false);
    }
  };

  return (
    <Door
      title="Two-step verification"
      say={
        useBackup
                ? "Enter one of your backup codes."
                : isTotp
                  ? "Enter the 6-digit code from your authenticator app."
                  : `We sent a code to ${pendingMfa.emailHint ?? "your inbox"}.`
      }
    >

        <form onSubmit={onSubmit} className="space-y-4">
          <TextInput
            autoFocus
            aria-label={useBackup ? "Backup code" : "6-digit code"}
            autoComplete="one-time-code"
            inputMode={useBackup ? "text" : "numeric"}
            pattern={useBackup ? undefined : "[0-9]*"}
            maxLength={useBackup ? 20 : 6}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder={useBackup ? "XXXX-XXXX" : "123456"}
            className="text-center tracking-[0.3em]"
          />

          <CheckRow plain done={trustDevice} onChange={setTrustDevice} title={`Trust this device for ${trustedDays} days`} />

          {error && (
            <DoorNote>{error}</DoorNote>
          )}
          {resendInfo && (
            <DoorNote tone="success">{resendInfo}</DoorNote>
          )}

          <Button
            type="submit"
            variant="primary"
            className="w-full"
            loading={loading}
            disabled={!code.trim()}
          >
            Verify
          </Button>
        </form>

        <div className="mt-4 flex items-center justify-between text-[length:var(--t-small)] text-[var(--text-muted)]">
          <button
            type="button"
            onClick={() => {
              setUseBackup((v) => !v);
              setCode("");
              setError(null);
            }}
            className="underline-offset-2 hover:underline"
          >
            {useBackup ? "Use your normal code" : "Use a backup code"}
          </button>
          {isEmail && !useBackup && (
            <button
              type="button"
              onClick={onResend}
              disabled={resending}
              className="underline-offset-2 hover:underline disabled:opacity-50"
            >
              {resending ? "Sending…" : "Send it again"}
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            clear();
            navigate("/login", { replace: true });
          }}
          className="mt-6 block w-full text-center text-[length:var(--t-small)] text-[var(--text-muted)] hover:text-[var(--text)]"
        >
          Back to signing in
        </button>
    </Door>
  );
}
