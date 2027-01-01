import { useState, type FormEvent, type ReactNode } from "react";

import type { AuthResponse } from "@/api/types";
import { passwordMeetsRules } from "@/components/account/PasswordChecklist";
import { usePasswordPolicy } from "@/hooks/usePasswordPolicy";
import { apiErrorMessage } from "@/utils/apiError";

import { NewPassword } from "./NewPassword";
import { Main, Page, Trouble, Words } from "./parts";

export const statusOf = (e: unknown): number | undefined => (e as { response?: { status?: number } })?.response?.status;

/** The end of every way back in: a new password, and they're signed in. */
export function ChoosePassword({
  badge,
  name,
  save,
  onIn,
  onDead,
}: {
  badge?: ReactNode;
  /** Who it's for, where that's known. */
  name?: string;
  save: (password: string) => Promise<AuthResponse>;
  onIn: (res: AuthResponse) => void;
  /** It ran out or was used in the meantime. */
  onDead: () => void;
}) {
  const policy = usePasswordPolicy();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = passwordMeetsRules(password, policy.min_length);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      onIn(await save(password));
    } catch (err) {
      setBusy(false);
      const code = statusOf(err);
      if (code === 404 || code === 409) return onDead();
      setError(apiErrorMessage(err, "That didn’t go through. Try again."));
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-1 flex-col">
      <Page
        id="new-password"
        badge={badge}
        title={name ? `Welcome back, ${name}` : "Choose a new password"}
        actions={
          <Main type="submit" loading={busy} disabled={!ready}>
            Save and sign in
          </Main>
        }
      >
        <Words>{name ? "Choose a new password. " : ""}Everywhere else you’re signed in, you’ll need it to sign in again.</Words>
        <div className="mt-6 flex w-full max-w-[22rem] flex-col gap-3 text-left">
          {/* So the phone's own password saver keeps the two together. */}
          {name && <input type="text" name="username" autoComplete="username" value={name} readOnly tabIndex={-1} className="sr-only" aria-hidden />}
          <NewPassword value={password} onChange={setPassword} />
        </div>
        {error && <Trouble>{error}</Trouble>}
        <Words className="text-sm">Your saved passwords have a password of their own. That one stays the same.</Words>
      </Page>
    </form>
  );
}
