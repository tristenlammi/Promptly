import { Bell, Download, X } from "lucide-react";
import { useState } from "react";

import { IosPushNote } from "@/components/pwa/IosPushNote";
import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { DEVICE_OFF_HINT, usePushSubscription } from "@/hooks/usePushSubscription";
import { useInstallPrompt } from "@/lib/installPrompt";
import { toast } from "@/store/toastStore";

const PUSH_HINT_KEY = "rooms:push-hint-dismissed";
const IOS_PUSH_HINT_KEY = "rooms:ios-push-hint-dismissed";

function wasDismissed(): boolean {
  try {
    return localStorage.getItem(PUSH_HINT_KEY) === "true";
  } catch {
    return false;
  }
}

/** Under the list, once: notifications on this device, and Rooms as its own app. */
export function Hints() {
  const push = usePushSubscription();
  const install = useInstallPrompt();
  const [dismissed, setDismissed] = useState(wasDismissed);
  const showPush = !dismissed && !push.loading && push.supported && push.serverConfigured === true && !push.subscribed && push.permission !== "denied";
  const showInstall = install.canPrompt && !install.standalone;
  // iPhone in Safari: notifications need Rooms on the Home Screen.
  const showIos = !dismissed && install.ios && !install.standalone;
  if (!showPush && !showInstall && !showIos) return null;
  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(PUSH_HINT_KEY, "true");
    } catch {
      /* until the next visit */
    }
  };
  const turnOn = () =>
    void push.subscribe().then((result) => {
      if (result === "off") toast.info(DEVICE_OFF_HINT, { duration: 10_000 });
      else if (result === null) toast.error("Notifications couldn't be turned on here.");
    });
  return (
    <div className="flex flex-col gap-2 px-4 pb-4 pt-6">
      {showIos && <IosPushNote appName="Rooms" dismissKey={IOS_PUSH_HINT_KEY} className="text-sm" />}
      {showPush && (
        <div className="rm-hint">
          <p>Hear it when somebody writes to you?</p>
          <Button size="sm" leftIcon={<Bell className="h-4 w-4" />} onClick={turnOn}>
            Turn on
          </Button>
          <IconButton label="Not now" icon={X} onClick={dismiss} />
        </div>
      )}
      {showInstall && (
        <Button variant="ghost" leftIcon={<Download className="h-4 w-4" />} onClick={() => void install.prompt()} className="self-start">
          Rooms as its own app
        </Button>
      )}
    </div>
  );
}
