import { Monitor } from "lucide-react";
import { Button, EmptyState } from "@/components/ui";
import { navigate } from "./router";

/** In place of what can only be done at the computer, on a page opened from another device. */
export function HereOnly({ what }: { what: string }) {
  return (
    <EmptyState
      icon={<Monitor />}
      title="Only at your computer"
      description={what}
      action={
        <Button size="sm" onClick={() => navigate({ name: "home" })}>
          Back to your projects
        </Button>
      }
    />
  );
}
