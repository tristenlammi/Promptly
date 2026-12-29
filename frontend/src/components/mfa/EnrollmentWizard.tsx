import { useState } from "react";
import { Mail, Smartphone } from "lucide-react";

import type {
  MfaEmailEnrollPayload,
  MfaEnrollmentCompletePayload,
  MfaTotpEnrollPayload,
} from "@/api/types";
import { Button } from "@/components/shared/Button";
import { Field, TextInput } from "@/components/shared/Field";
import { apiErrorMessage } from "@/utils/apiError";

import { BackupCodesPanel } from "./BackupCodesPanel";

/** Steps the wizard walks through, in order. */
type Step =
  | "choose"
  | "totp_show"
  | "totp_verify"
  | "email_send"
  | "email_verify"
  | "backup";

/** Caller injects the right API methods so the same wizard works for
 * the forced-enrollment flow (which uses ``...forced`` endpoints
 * and an enrollment token) *and* the self-service flow from settings
 * (which uses the regular session). Keeping the network plumbing as
 * props keeps the UI logic free of any auth-flow knowledge. */
export interface EnrollmentApi {
  beginTotp: () => Promise<MfaTotpEnrollPayload>;
  verifyTotp: (code: string) => Promise<MfaEnrollmentCompletePayload>;
  beginEmail: (emailAddress?: string) => Promise<MfaEmailEnrollPayload>;
  verifyEmail: (code: string) => Promise<MfaEnrollmentCompletePayload>;
}

export interface EnrollmentWizardProps {
  api: EnrollmentApi;
  /** Pre-fill for the email-method input. */
  defaultEmail?: string;
  /** "Title" shown above the picker — copy varies by entry context. */
  heading: string;
  subheading: string;
  /** Called once the user clicks "I've saved my codes" on the final
   * screen. The full enrollment payload is provided so callers can
   * (e.g.) flip auth state with the freshly-issued access token. */
  onComplete: (payload: MfaEnrollmentCompletePayload) => void;
  /** Optional cancel target — hides the cancel link if omitted. */
  onCancel?: () => void;
}

export function EnrollmentWizard({
  api,
  defaultEmail,
  heading,
  subheading,
  onComplete,
  onCancel,
}: EnrollmentWizardProps) {
  const [step, setStep] = useState<Step>("choose");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [totpPayload, setTotpPayload] = useState<MfaTotpEnrollPayload | null>(
    null
  );
  const [emailHint, setEmailHint] = useState<string | null>(null);
  const [emailAddress, setEmailAddress] = useState<string>(defaultEmail ?? "");

  const [code, setCode] = useState("");
  const [final, setFinal] = useState<MfaEnrollmentCompletePayload | null>(null);

  const reset = () => {
    setStep("choose");
    setTotpPayload(null);
    setEmailHint(null);
    setCode("");
    setError(null);
    setFinal(null);
  };

  const explainError = (err: unknown): string =>
    apiErrorMessage(err, "Something went wrong.");

  // -------------------- Step: choose --------------------
  if (step === "choose") {
    return (
      <Wrap heading={heading} subheading={subheading} onCancel={onCancel}>
        <div className="grid gap-3">
          <MethodCard
            icon={<Smartphone className="h-5 w-5" />}
            title="Authenticator app"
            description="An app on your phone that shows a new code every half minute. The safest choice."
            onClick={async () => {
              setError(null);
              setBusy(true);
              try {
                const payload = await api.beginTotp();
                setTotpPayload(payload);
                setStep("totp_show");
              } catch (err) {
                setError(explainError(err));
              } finally {
                setBusy(false);
              }
            }}
            disabled={busy}
          />
          <MethodCard
            icon={<Mail className="h-5 w-5" />}
            title="Email"
            description="A 6-digit code comes by email each time you sign in. This server has to be able to send email."
            onClick={() => {
              setStep("email_send");
            }}
            disabled={busy}
          />
        </div>
        {error && <ErrorBanner>{error}</ErrorBanner>}
      </Wrap>
    );
  }

  // -------------------- Step: TOTP — show secret/QR --------------------
  if (step === "totp_show" && totpPayload) {
    return (
      <Wrap
        heading="Scan the QR code"
        subheading="Open your authenticator app and add a new account, then continue."
        onCancel={onCancel}
        onBack={reset}
      >
        <div className="flex flex-col items-center gap-3">
          <img
            src={totpPayload.qr_data_uri}
            alt="QR code for your authenticator app"
            className="h-44 w-44 rounded-card border border-[var(--border)] bg-white p-2"
          />
          <p className="text-center text-[length:var(--t-small)] text-[var(--text-muted)]">
            Can't scan? Enter this key manually:
          </p>
          <code className="select-all rounded-input border border-[var(--border)] bg-[var(--bg)] px-3 py-1 font-mono text-xs tracking-wider">
            {totpPayload.secret}
          </code>
        </div>
        <Button
          variant="primary"
          className="mt-4 w-full"
          onClick={() => setStep("totp_verify")}
        >
          I've added it
        </Button>
      </Wrap>
    );
  }

  // -------------------- Step: TOTP — verify --------------------
  if (step === "totp_verify") {
    return (
      <Wrap
        heading="Confirm the code"
        subheading="Enter the 6-digit code your authenticator is showing now."
        onCancel={onCancel}
        onBack={() => setStep("totp_show")}
      >
        <CodeInput value={code} onChange={setCode} />
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <Button
          variant="primary"
          className="mt-4 w-full"
          loading={busy}
          disabled={code.trim().length < 6}
          onClick={async () => {
            setError(null);
            setBusy(true);
            try {
              const payload = await api.verifyTotp(code.trim());
              setFinal(payload);
              setStep("backup");
            } catch (err) {
              setError(explainError(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          Verify and continue
        </Button>
      </Wrap>
    );
  }

  // -------------------- Step: Email — pick + send --------------------
  if (step === "email_send") {
    return (
      <Wrap
        heading="Send a code to your email"
        subheading="We'll send a 6-digit code to confirm you can read mail at this address."
        onCancel={onCancel}
        onBack={reset}
      >
        <Field label="Email address">
          <TextInput
            type="email"
            value={emailAddress}
            onChange={(e) => setEmailAddress(e.target.value)}
            placeholder="you@example.com"
          />
        </Field>
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <Button
          variant="primary"
          className="mt-4 w-full"
          loading={busy}
          disabled={!emailAddress.trim()}
          onClick={async () => {
            setError(null);
            setBusy(true);
            try {
              const payload = await api.beginEmail(emailAddress.trim());
              setEmailHint(payload.email_hint);
              setStep("email_verify");
            } catch (err) {
              setError(explainError(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          Send code
        </Button>
      </Wrap>
    );
  }

  // -------------------- Step: Email — verify --------------------
  if (step === "email_verify") {
    return (
      <Wrap
        heading="Enter the code"
        subheading={`We sent a 6-digit code to ${emailHint ?? "your inbox"}.`}
        onCancel={onCancel}
        onBack={() => setStep("email_send")}
      >
        <CodeInput value={code} onChange={setCode} />
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <Button
          variant="primary"
          className="mt-4 w-full"
          loading={busy}
          disabled={code.trim().length < 6}
          onClick={async () => {
            setError(null);
            setBusy(true);
            try {
              const payload = await api.verifyEmail(code.trim());
              setFinal(payload);
              setStep("backup");
            } catch (err) {
              setError(explainError(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          Verify and continue
        </Button>
        <button
          type="button"
          onClick={async () => {
            setError(null);
            setBusy(true);
            try {
              const payload = await api.beginEmail(emailAddress.trim() || undefined);
              setEmailHint(payload.email_hint);
            } catch (err) {
              setError(explainError(err));
            } finally {
              setBusy(false);
            }
          }}
          disabled={busy}
          className="mt-3 block w-full text-center text-[length:var(--t-small)] text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50"
        >
          Didn't get it? Send it again
        </button>
      </Wrap>
    );
  }

  // -------------------- Step: backup codes --------------------
  if (step === "backup" && final) {
    return (
      <Wrap
        heading="Save your backup codes"
        subheading="Each code can be used once if you lose access to your authenticator. Keep them somewhere safe. They won't be shown again."
      >
        <BackupCodesPanel codes={final.backup_codes} />
        <Button
          variant="primary"
          className="mt-4 w-full"
          onClick={() => onComplete(final)}
        >
          I've saved my codes
        </Button>
        <p className="mt-3 text-center text-[13px] text-[var(--text-muted)]">
          Codes come from {final.method === "totp" ? "your authenticator app" : "your email"}.
        </p>
      </Wrap>
    );
  }

  // Unreachable, but keep TS happy.
  return null;
}

// =====================================================================
// Layout helpers
// =====================================================================
function Wrap({
  heading,
  subheading,
  children,
  onCancel,
  onBack,
}: {
  heading: string;
  subheading: string;
  children: React.ReactNode;
  onCancel?: () => void;
  onBack?: () => void;
}) {
  return (
    <div className="w-full max-w-md">
      <div className="mb-5 flex items-center gap-3">
        <img src="/promptly-icon.svg" alt="" className="h-11 w-11 shrink-0 rounded-[12px]" />
        <div>
          <h1 className="text-[length:var(--t-title)] font-semibold leading-tight">{heading}</h1>
          <p className="ui-small mt-0.5">{subheading}</p>
        </div>
      </div>
      <div className="ui-card !p-6">
        {children}
      </div>
      {(onBack || onCancel) && (
        <div className="mt-4 flex items-center justify-between text-[length:var(--t-small)] text-[var(--text-muted)]">
          {onBack ? (
            <button onClick={onBack} className="ui-reach relative underline-offset-2 hover:underline">
              Back
            </button>
          ) : (
            <span />
          )}
          {onCancel && (
            <button
              onClick={onCancel}
              className="ui-reach relative underline-offset-2 hover:underline"
            >
              Cancel
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function MethodCard({
  icon,
  title,
  description,
  onClick,
  disabled,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex items-start gap-3 ui-card !p-4 text-left transition-colors hover:bg-[var(--hover)] disabled:opacity-60"
    >
      <div className="mt-0.5 text-[var(--text-muted)]">{icon}</div>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{title}</div>
        <div className="ui-small mt-0.5">
          {description}
        </div>
      </div>
    </button>
  );
}

function CodeInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <TextInput
      autoFocus
      aria-label="6-digit code"
      autoComplete="one-time-code"
      inputMode="numeric"
      pattern="[0-9]*"
      maxLength={6}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder="123456"
      className="text-center tracking-[0.5em]"
    />
  );
}

function ErrorBanner({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="alert"
      className="mt-3 rounded-[var(--r-btn)] bg-[var(--danger-bg)] px-3 py-2.5 text-[13px] text-[var(--danger-ink)]"
    >
      {children}
    </div>
  );
}
