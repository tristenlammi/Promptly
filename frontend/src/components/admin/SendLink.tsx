import { Check, Copy, Share2 } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/shared/Button";
import { reachOf } from "@/join/plan";

/** A link for one person, shown once: a code to scan, or to copy or send. */
export function SendLink({ url, qr, name, title, text, lead, children, testId }: { url: string; qr: string; name: string; title: string; text: string; lead: ReactNode; children: ReactNode; testId: string }) {
  const box = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const [byHand, setByHand] = useState(false);
  const canShare = typeof navigator.share === "function";
  const reach = reachOf(url);

  const copy = async () => {
    // The clipboard isn't there on a plain http address; the old way still is.
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch {
      box.current?.focus();
      box.current?.select();
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
    }
    setByHand(!ok);
    setCopied(ok);
    if (ok) window.setTimeout(() => setCopied(false), 2000);
  };

  const share = async () => {
    try {
      await navigator.share({ title, text, url });
    } catch (e) {
      if ((e as DOMException)?.name !== "AbortError") void copy();
    }
  };

  return (
    <div className="flex flex-col items-center gap-5" data-testid={testId}>
      <p className="text-center text-sm text-[var(--text-muted)]">{lead}</p>
      <div className="rounded-3xl bg-white p-4 shadow-[var(--shadow-md)]">
        <img src={qr} alt={`Code for ${name} to scan`} className="h-52 w-52" />
      </div>
      <div className="flex w-full items-center gap-2">
        <input
          ref={box}
          readOnly
          value={url}
          onFocus={(e) => e.target.select()}
          aria-label="The link"
          data-testid="invite-url"
          className="h-10 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-xs text-[var(--text-muted)] outline-none focus:border-[var(--highlight)]"
        />
        <Button
          size="md"
          onClick={() => void copy()}
          leftIcon={copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
        {canShare && (
          <Button size="md" onClick={() => void share()} leftIcon={<Share2 className="h-4 w-4" aria-hidden />}>
            Send
          </Button>
        )}
      </div>
      <div className="text-center text-xs leading-relaxed text-[var(--text-muted)]" aria-live="polite">
        {byHand && <p className="mb-1 text-[var(--text)]">Couldn’t copy it by itself. It’s selected: copy it by hand.</p>}
        <p>{children}</p>
        {reach === "home" && <p className="mt-1.5">This address opens only at home, on your own Wi-Fi.</p>}
        {reach === "here" && (
          <p className="mt-1.5 text-[var(--warning-text)] dark:text-[var(--warning)]">
            This address opens only on this computer. Open Promptly at the address your phone uses, and make a new link
            there.
          </p>
        )}
      </div>
    </div>
  );
}
