import { Eye, EyeOff } from "lucide-react";
import { useState, type ReactNode } from "react";

import { PasswordChecklist } from "@/components/account/PasswordChecklist";
import { usePasswordPolicy } from "@/hooks/usePasswordPolicy";

/** A field on these pages: tall, and large enough that a phone doesn't zoom in. */
export const FIELD =
  "h-[3.25rem] w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 text-[1.0625rem] text-[var(--text)] outline-none transition focus:border-[var(--highlight)]";

/** One box for a new password, which can be looked at, and the rules as they're met. */
export function NewPassword({ value, onChange, label, autoFocus }: { value: string; onChange: (v: string) => void; label?: ReactNode; autoFocus?: boolean }) {
  const policy = usePasswordPolicy();
  const [shown, setShown] = useState(false);
  return (
    <>
      <label className="block">
        <span className={label ? "mb-1.5 block text-sm text-[var(--text-muted)]" : "sr-only"}>{label ?? "Password"}</span>
        <span className="relative block">
          <input
            type={shown ? "text" : "password"}
            name="password"
            value={value}
            autoFocus={autoFocus}
            onChange={(e) => onChange(e.target.value)}
            autoComplete="new-password"
            autoCapitalize="none"
            maxLength={policy.max_length}
            aria-describedby="join-rules"
            placeholder={label ? undefined : "Password"}
            className={`${FIELD} pr-14`}
          />
          <button
            type="button"
            onClick={() => setShown((v) => !v)}
            aria-label={shown ? "Hide password" : "Show password"}
            className="absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--hover)]"
          >
            {shown ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
          </button>
        </span>
      </label>
      <div className="pl-1">
        <PasswordChecklist id="join-rules" password={value} minLength={policy.min_length} />
      </div>
    </>
  );
}
