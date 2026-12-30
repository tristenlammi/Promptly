import { useState } from "react";

import { apiClient } from "@/api/client";
import { Button } from "@/components/shared/Button";
import { openedByAndroidApp } from "@/lib/appLaunch";
import { hasAndroidWatch, openHandoff, watchLink } from "@/rtc/voice/androidApp";
import { toast } from "@/store/toastStore";

/** The way to a watch: the app's own screen on a phone that can, a line about how on anything else. */
export function ConnectWatch({ label = "Connect a watch", hint = true }: { label?: string; hint?: boolean }) {
  const [busy, setBusy] = useState(false);
  if (!hasAndroidWatch())
    return hint ? (
      <p className="mt-2 text-[15px] text-[var(--text-muted)]">
        {openedByAndroidApp()
          ? "The Promptly app on this phone can't read a watch yet. Update it, then open Health again."
          : "To bring in a watch, open Health in Promptly for Android on the phone your watch is paired with."}
      </p>
    ) : null;
  const open = async () => {
    setBusy(true);
    try {
      const { data } = await apiClient.post<{ code: string }>("/devices/pair", { origin: window.location.origin });
      openHandoff(watchLink(data.code));
    } catch {
      toast.error("Couldn't open it. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button className="mt-3" disabled={busy} onClick={() => void open()}>
      {label}
    </Button>
  );
}
