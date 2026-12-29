import { ChangePasswordPanel } from "@/components/account/ChangePasswordPanel";
import { Door } from "@/components/account/Door";
import { useAuthStore } from "@/store/authStore";

/** First sign-in with a password an admin chose: pick your own before
 *  anything else (R-259). The backend refuses everything but the account
 *  endpoints until then; this is the only screen until it's done. */
export function ForcePasswordChangePage() {
  const user = useAuthStore((s) => s.user);
  return (
    <Door title="Choose your own password">
        {user?.admin_notice_kind === "password_reset" && user.admin_notice_at ? (
          <p className="mb-4 text-sm text-[var(--text-muted)]">
            Your administrator reset your password on{" "}
            {new Date(user.admin_notice_at).toLocaleDateString(undefined, { dateStyle: "medium" })}.
            Pick a new one to continue. If you didn&apos;t ask for this, tell them.
          </p>
        ) : (
          <p className="mb-4 text-sm text-[var(--text-muted)]">
            {user?.username ? `Welcome, ${user.username}. ` : ""}Your account was set up with a
            password someone else chose. Pick a new one to continue.
          </p>
        )}
        <ChangePasswordPanel />
    </Door>
  );
}
