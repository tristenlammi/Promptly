import { useEffect } from "react";
import { create } from "zustand";

/** How many open pages say themselves that there's no connection. One message
 *  is enough: while there's such a page the floating one stays away, and with
 *  it off the page's own buttons at the bottom. */
export const useOfflineSaid = create<{ n: number }>(() => ({ n: 0 }));

export function useSaysOffline(active = true): void {
  useEffect(() => {
    if (!active) return;
    useOfflineSaid.setState((s) => ({ n: s.n + 1 }));
    return () => useOfflineSaid.setState((s) => ({ n: s.n - 1 }));
  }, [active]);
}
