import { useState } from "react";
import { CheckCircle2 } from "lucide-react";

import { authApi } from "@/api/auth";
import { usePasswordPolicy } from "@/hooks/usePasswordPolicy";
import { toast, useToastStore } from "@/store/toastStore";
import { useAuthStore } from "@/store/authStore";
import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { Field, TextInput } from "@/components/shared/Field";
import { apiErrorMessage } from "@/utils/apiError";

import { PasswordChecklist, passwordMeetsRules } from "./PasswordChecklist";

/** The form to change your password (Settings, and the first sign-in).
 *
 *  Verifies the current password server-side, enforces the strength policy
 *  on the new one, and — because the server rotates ``token_version`` —
 *  swaps in the fresh access token it returns so this tab stays signed in
 *  while every OTHER session is logged out. */

export function ChangePasswordPanel({ onChanged }: { onChanged?: () => void } = {}) {
  const policy = usePasswordPolicy();
  const MIN_LEN = policy.min_length;
  const setAccessToken = useAuthStore((s) => s.setAccessToken);
  const setUser = useAuthStore((s) => s.setUser);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  // The server's answer, shown in the form (not a toast that outlives it).
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const mismatch = confirm.length > 0 && confirm !== next;
  const sameAsOld = next.length > 0 && next === current;
  const canSubmit =
    current.length > 0 &&
    passwordMeetsRules(next, MIN_LEN) &&
    confirm === next &&
    next !== current &&
    !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      const res = await authApi.changePassword(current, next);
      if (res.access_token) setAccessToken(res.access_token);
      // Clears must_change_password, which lifts the first-sign-in gate.
      if (res.user) setUser(res.user);
      setCurrent("");
      setNext("");
      setConfirm("");
      // An error toast from an earlier try would otherwise still be up.
      useToastStore.setState((s) => ({ toasts: s.toasts.filter((t) => t.type !== "error") }));
      setDone(true);
      toast.success("Your new password is saved. Other devices were signed out.");
      onChanged?.();
    } catch (e: unknown) {
      setError(apiErrorMessage(e, "Couldn't change your password. Try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field label="Current password">
        <TextInput
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(e) => {
            setCurrent(e.target.value);
            setDone(false);
          }}
        />
      </Field>
      <div>
        <Field label="New password" error={sameAsOld ? "Choose a different password from your current one." : undefined}>
          <TextInput
            type="password"
            autoComplete="new-password"
            aria-describedby="new-password-rules"
            value={next}
            onChange={(e) => {
              setNext(e.target.value);
              setError(null);
              setDone(false);
            }}
          />
        </Field>
        <PasswordChecklist id="new-password-rules" password={next} minLength={MIN_LEN} />
      </div>
      <Field label="New password again" error={mismatch ? "Passwords don't match." : undefined}>
        <TextInput type="password" autoComplete="new-password" aria-invalid={mismatch || undefined} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </Field>
      {error && (
        <Callout tone="danger">
          <span role="alert" data-testid="password-error">
            {error}
          </span>
        </Callout>
      )}
      {done && (
        <p role="status" className="flex items-center gap-1.5 text-sm font-medium text-[var(--success)]">
          <CheckCircle2 className="h-4 w-4" aria-hidden /> Password changed.
        </p>
      )}
      <div className="flex items-center justify-between gap-3">
        <p className="ui-small">Your other devices are signed out.</p>
        <Button type="submit" variant="primary" disabled={!canSubmit} loading={saving}>
          Change password
        </Button>
      </div>
    </form>
  );
}
