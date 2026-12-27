import { Monitor } from "lucide-react";
import { Button, EmptyState } from "@/components/ui";
import { isBare, theComputer } from "@/lib/away";
import { navigate } from "./router";

/** In place of what can only be done at the computer, on a page opened from another device. */
export function HereOnly({ what }: { what: string }) {
  return (
    <EmptyState
      icon={<Monitor />}
      title={`Only at ${theComputer()}`}
      description={what}
      action={
        // The list is around this page then, and has its own way back.
        isBare() ? undefined : (
          <Button size="sm" onClick={() => navigate({ name: "home" })}>
            Back to your projects
          </Button>
        )
      }
    />
  );
}
