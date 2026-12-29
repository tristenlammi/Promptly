import { Door, DoorNote } from "@/components/account/Door";
import { TextInput, Field } from "@/components/shared/Field";
import { peekReturnTo, rememberReturnTo } from "@/lib/returnTo";
import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { authApi } from "@/api/auth";
import type { AuthResponse } from "@/api/types";
import { apiErrorMessage } from "@/utils/apiError";
import { useAuthStore } from "@/store/authStore";
import { Button } from "@/components/shared/Button";

// Friendly copy for the ``?sso_error=`` codes the OIDC callback bounces back
// with. Kept generic — never leak provider internals to the login screen.
const SSO_ERROR_MESSAGES: Record<string, string> = {
  no_account:
    "No Promptly account matches that sign-in. Ask your administrator for an invite.",
  no_verified_email:
    "Your identity provider didn't share a verified email, so we couldn't match your account.",
  bad_state: "That sign-in link expired or was invalid. Please try again.",
  verify_failed:
    "We couldn't verify the sign-in with your identity provider. Please try again.",
  provider_unreachable:
    "Couldn't reach the single sign-on provider. Please try again shortly.",
  provider_denied: "Sign-in was cancelled or denied at the provider.",
  sso_disabled: "Single sign-on isn't enabled on this server.",
  no_public_address:
    "Single sign-on needs this server's public address. Ask your administrator to set it in Settings, This Promptly, Address and email.",
  linked_elsewhere:
    "This Promptly account is linked to a different sign-in at your identity provider. Ask your administrator.",
};

export function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [searchParams] = useSearchParams();
  const { data: sso } = useQuery({
    queryKey: ["sso-status"],
    queryFn: () => authApi.ssoStatus(),
    staleTime: 60_000,
  });

  // A link that needed signing in first (the share page sends ``?next=``).
  useEffect(() => {
    rememberReturnTo(searchParams.get("next"));
  }, [searchParams]);

  // Why we're here, when it was on purpose.
  const signedOut = searchParams.get("signed_out");
  const signedOutNote =
    signedOut === "mfa_disabled"
      ? "Two-step verification is off, and you've been signed out everywhere. Sign in again."
      : signedOut === "password_reset"
        ? "Your password is changed, and you've been signed out everywhere. Sign in with the new one."
        : signedOut === "everywhere"
          ? "You've been signed out on every device."
          : null;

  // Surface an SSO failure the callback redirected back with.
  useEffect(() => {
    const code = searchParams.get("sso_error");
    if (code) {
      setError(
        SSO_ERROR_MESSAGES[code] ?? "Single sign-on failed. Please try again."
      );
    }
  }, [searchParams]);

  const status = useAuthStore((s) => s.status);
  const loginSuccess = useAuthStore((s) => s.loginSuccess);
  const setStatus = useAuthStore((s) => s.setStatus);
  const setPendingMfa = useAuthStore((s) => s.setPendingMfa);
  const navigate = useNavigate();

  // Signed in, or a second step to take — the same for a password sign-in
  // and an SSO one that still needs MFA.
  const applyAuthResponse = (res: AuthResponse) => {
    switch (res.status) {
      case "ok":
        loginSuccess(res.user, res.access_token);
        navigate(peekReturnTo("/today"), { replace: true });
        break;
      case "mfa_required":
        setPendingMfa({
          kind: "challenge",
          token: res.challenge_token,
          method: res.method,
          emailHint: res.email_hint ?? null,
          expiresAt: Date.now() + res.expires_in * 1000,
        });
        setStatus("mfa_required");
        navigate("/mfa/verify", { replace: true });
        break;
      case "mfa_enrollment_required":
        setPendingMfa({
          kind: "enrollment",
          token: res.enrollment_token,
          expiresAt: Date.now() + res.expires_in * 1000,
        });
        setStatus("mfa_enrollment_required");
        navigate("/mfa/enroll", { replace: true });
        break;
    }
  };

  // Back from SSO with Promptly's own second factor still to do (R-140).
  const ssoContinue = searchParams.get("sso") === "continue";
  useEffect(() => {
    if (!ssoContinue) return;
    authApi
      .oidcPending()
      .then(applyAuthResponse)
      .catch((err) => setError(apiErrorMessage(err, "That sign-in expired. Try again.")));
    // Once per arrival; the cookie it reads is single-use.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ssoContinue]);

  if (status === "authenticated") {
    return <Navigate to={peekReturnTo("/today")} replace />;
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      applyAuthResponse(await authApi.login(email, password));
    } catch (err) {
      setError(apiErrorMessage(err, "Request failed"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Door title="Promptly" say="Your family's private space">

        <form onSubmit={onSubmit} className="space-y-3">
          <LabeledInput
            label="Email or username"
            type="text"
            value={email}
            onChange={setEmail}
            required
            autoFocus
            autoComplete="username"
          />
          <LabeledInput
            label="Password"
            type="password"
            value={password}
            onChange={setPassword}
            required
            autoComplete="current-password"
          />

          {signedOutNote && !error && (
            <DoorNote tone="quiet">{signedOutNote}</DoorNote>
          )}
          {error && (
            <DoorNote>{error}</DoorNote>
          )}

          <Button type="submit" variant="primary" className="w-full" loading={loading}>
            Sign in
          </Button>
          <p className="ui-small text-right">
            <Link to="/forgot-password" className="font-medium underline decoration-[var(--border-strong)] underline-offset-2">
              Forgot password?
            </Link>
          </p>
        </form>

        {sso?.enabled && (
          <>
            <div className="my-4 flex items-center gap-3 text-xs font-medium text-[var(--text-muted)]">
              <span className="h-px flex-1 bg-[var(--border)]" />
              or
              <span className="h-px flex-1 bg-[var(--border)]" />
            </div>
            <button
              type="button"
              onClick={() => {
                // Carry the destination through the identity provider.
                const next = peekReturnTo("/");
                window.location.href = `/api/auth/oidc/login?next=${encodeURIComponent(next)}`;
              }}
              className="ui-btn w-full" data-variant="secondary"
            >
              {sso.button_label || "Sign in with your other account"}
            </button>
          </>
        )}

        <p className="ui-small mt-4 text-center">
          No account yet? Ask the person who set up Promptly for one.
        </p>
    </Door>
  );
}

function LabeledInput({
  label,
  value,
  onChange,
  ...rest
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  return (
    <Field label={label}>
      <TextInput
        {...rest}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}
