import { useCallback } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

/** Something laid over the page has an address of its own: the phone's Back
 *  closes it, and only it. */
export function useOver() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const mine = (location.state as { over?: number } | null)?.over ?? 0;
  const to = useCallback((change: (p: URLSearchParams) => void) => {
    const next = new URLSearchParams(window.location.search);
    change(next);
    const s = next.toString();
    return `${window.location.pathname}${s ? `?${s}` : ""}`;
  }, []);
  const open = useCallback((key: string, value: string) => navigate(to((p) => p.set(key, value)), { state: { over: mine + 1 } }), [navigate, to, mine]);
  const change = useCallback((key: string, value: string) => navigate(to((p) => p.set(key, value)), { replace: true, state: { over: mine } }), [navigate, to, mine]);
  const close = useCallback((key: string) => (mine > 0 ? navigate(-1) : navigate(to((p) => p.delete(key)), { replace: true })), [navigate, to, mine]);
  return { params, open, change, close };
}
