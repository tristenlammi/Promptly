import { useCallback } from "react";
import { useNavigate } from "react-router-dom";

import type { AuthResponse } from "@/api/types";
import { rememberReturnTo } from "@/lib/returnTo";
import { useAuthStore } from "@/store/authStore";

/** In, or on to a second step first (where this Promptly asks for one),
 *  and from there to ``to``: the same as signing in on the login page. */
export function useArrive(): (res: AuthResponse, to: string) => void {
  const navigate = useNavigate();
  return useCallback(
    (res, to) => {
      const { loginSuccess, setPendingMfa, setStatus } = useAuthStore.getState();
      if (res.status === "ok") {
        loginSuccess(res.user, res.access_token);
        navigate(to, { replace: true });
        return;
      }
      rememberReturnTo(to);
      const expiresAt = Date.now() + res.expires_in * 1000;
      if (res.status === "mfa_required") {
        setPendingMfa({
          kind: "challenge",
          token: res.challenge_token,
          method: res.method,
          emailHint: res.email_hint ?? null,
          expiresAt,
        });
        setStatus("mfa_required");
        navigate("/mfa/verify", { replace: true });
      } else {
        setPendingMfa({ kind: "enrollment", token: res.enrollment_token, expiresAt });
        setStatus("mfa_enrollment_required");
        navigate("/mfa/enroll", { replace: true });
      }
    },
    [navigate]
  );
}
