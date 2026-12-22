import { useEffect } from "react";
import { create } from "zustand";
import { call } from "@/lib/engine";
import type { AppInfo } from "@/protocol";

/** `app.info`: version, platform, data folder, home folder. Loaded once. */
export const useAppInfoStore = create<{ info: AppInfo | null; loading: boolean }>(() => ({ info: null, loading: false }));

export async function loadAppInfo(): Promise<void> {
  useAppInfoStore.setState({ loading: true });
  try {
    useAppInfoStore.setState({ info: await call("app.info", {}) });
  } catch {
    // Shown as unknown; retried on the next reconnect.
  } finally {
    useAppInfoStore.setState({ loading: false });
  }
}

export function useAppInfo(): AppInfo | null {
  const info = useAppInfoStore((s) => s.info);
  const loading = useAppInfoStore((s) => s.loading);
  useEffect(() => {
    if (!info && !loading) void loadAppInfo();
  }, [info, loading]);
  return info;
}
