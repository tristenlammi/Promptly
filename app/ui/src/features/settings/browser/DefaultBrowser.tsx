import { useCallback, useEffect, useState } from "react";
import { Button, toast } from "@/components/ui";
import { getShell, shellError } from "@/lib/shell";
import { isMac } from "@/lib/keys/chords";
import { Row } from "../ui";

/** Links from other programs open in Promptly. Only Windows' own settings can choose that. */
export function DefaultBrowser() {
  /** null: Windows does not offer this copy, as it was not installed. */
  const [on, setOn] = useState<boolean | null>(null);
  const ask = useCallback(async (choose?: boolean) => {
    try {
      const r = await getShell()?.web?.("default", choose ? { on: true } : undefined);
      setOn(typeof r === "boolean" ? r : null);
    } catch (e) {
      if (choose) toast.error(shellError(e));
    }
  }, []);
  // Again when the person comes back from there.
  useEffect(() => {
    const look = () => void ask();
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [ask]);
  if (on === null) return null;
  return (
    <Row label="Default browser" hint={on ? "Links from your other programs open here." : isMac ? "Your Mac asks once. Then links from your other apps open here." : "Opens Windows' settings. Press Set default there, and links from your other programs open here."}>
      {on ? (
        <span className="text-sm text-fg-muted">Promptly</span>
      ) : (
        <Button size="sm" onClick={() => void ask(true)}>
          Make it Promptly
        </Button>
      )}
    </Row>
  );
}
