import { Smartphone } from "lucide-react";

import { cn } from "@/utils/cn";

import { hasPhoneBrowser, setSwitchOn, useSwitchOn } from "./phoneBrowser";

/** Only in the Android app: whether its switch to the browser is on top of the pages. */
export function PhoneSwitchPanel() {
  const on = useSwitchOn();
  if (!hasPhoneBrowser()) return null;
  return (
    <section className="mt-4 overflow-hidden rounded-card border border-[var(--border)] bg-[var(--surface)]">
      <header className="flex items-center gap-2 border-b border-[var(--border)] px-4 py-3">
        <Smartphone className="h-4 w-4 text-[var(--text-muted)]" />
        <h3 className="text-sm font-semibold">On this phone</h3>
      </header>
      <div className="flex items-start justify-between gap-4 px-4 py-4">
        <div className="min-w-0 flex-1">
          <p id="phone-switch" className="text-sm font-semibold">
            Switch to the browser
          </p>
          <p className="mt-1 text-xs text-[var(--text-muted)]">Promptly and Browser on top of every page. Off, the browser is still there under its own icon.</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby="phone-switch"
          onClick={() => setSwitchOn(!on)}
          className={cn(
            "relative mt-1 inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition before:absolute before:-inset-3 before:content-['']",
            on ? "bg-[var(--accent-strong)]" : "bg-black/15 dark:bg-white/15",
            "focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)]"
          )}
        >
          <span aria-hidden className={cn("inline-block h-5 w-5 transform rounded-full bg-white shadow transition", on ? "translate-x-5" : "translate-x-0.5")} />
        </button>
      </div>
    </section>
  );
}
