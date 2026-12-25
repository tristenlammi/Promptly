import { useEffect, useState } from "react";
import { Button, ConfirmDialog, Select } from "@/components/ui";
import { ClearData } from "@/features/browser/history/ClearData";
import { history, type Keep } from "@/features/browser/history/api";
import { openClear } from "@/features/browser/history/open";
import { shellError } from "@/lib/shell";
import { Row } from "../ui";

const KEEPS: { value: Keep; label: string }[] = [
  { value: "never", label: "Don't keep any" },
  { value: "7", label: "7 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "A year" },
  { value: "forever", label: "Until I clear it" },
];

/** How long the browser's history is kept, and clearing it. */
export function HistorySettings() {
  const [keep, setKeep] = useState<Keep>();
  const [next, setNext] = useState<Keep | null>(null);
  const [error, setError] = useState("");
  const ask = async (to?: Keep) => {
    const r = (await history({ do: "keep", keep: to })) as { keep?: Keep } | null;
    if (r?.keep) setKeep(r.keep);
  };
  useEffect(() => void ask().catch((e) => setError(shellError(e))), []);
  const at = (k: Keep | undefined) => KEEPS.findIndex((x) => x.value === k);
  const choose = (to: Keep) => {
    setError("");
    // Shorter takes away what is there.
    if (at(to) < at(keep)) setNext(to);
    else void ask(to).catch((e) => setError(shellError(e)));
  };
  return (
    <>
      <h2 className="mb-1 mt-8 text-base font-semibold text-fg">History</h2>
      <p className="text-sm text-fg-muted">The pages you visit, to find them again and to finish addresses as you type. It is kept on this computer, and the chat cannot see it.</p>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger-text">
          {error}
        </p>
      ) : null}
      <Row label="Keep history for" hint={keep === "never" ? "Your open tabs, and the last ones you closed, are still remembered." : keep === "forever" ? "Nothing is removed until you do it." : "What is older is removed by itself."}>
        <Select aria-label="Keep history for" value={keep} onChange={choose} options={KEEPS} className="w-40" />
      </Row>
      <Row label="Clear browsing data" hint="History, cookies, saved copies of pages and the list of downloads.">
        <Button size="sm" onClick={openClear}>
          Choose what to clear
        </Button>
      </Row>
      <ConfirmDialog
        open={next !== null}
        onOpenChange={(o) => !o && setNext(null)}
        title={next === "never" ? "Remove your history?" : "Remove older history?"}
        description={next === "never" ? "All of it is removed now, and no more is kept. This cannot be undone." : `Everything older than ${KEEPS[at(next ?? undefined)]?.label.toLowerCase()} is removed now. This cannot be undone.`}
        confirmLabel="Remove"
        destructive
        onConfirm={() => ask(next!)}
      />
      <ClearData />
    </>
  );
}
