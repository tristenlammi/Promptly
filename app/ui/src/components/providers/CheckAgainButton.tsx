import { RefreshCw } from "lucide-react";
import { Button, toast } from "@/components/ui";
import { errorMessage } from "@/lib/engine/types";
import { refreshProviders, useProvidersStore } from "@/stores";

/** "Check again": looks for installed agents and sign-ins, with progress and the engine's error. */
export function CheckAgainButton({ size = "md" }: { size?: "sm" | "md" }) {
  const refreshing = useProvidersStore((s) => s.refreshing);
  return (
    <Button
      size={size}
      icon={<RefreshCw />}
      loading={refreshing}
      onClick={() =>
        void refreshProviders().catch((e: unknown) => toast.error("Couldn't look again", { description: errorMessage(e) }))
      }
    >
      {refreshing ? "Checking…" : "Check again"}
    </Button>
  );
}
