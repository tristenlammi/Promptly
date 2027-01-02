import { Check } from "lucide-react";
import { create } from "zustand";
import { ConfirmDialog, type MenuEntry } from "@/components/ui";
import { isMac } from "@/lib/keys/chords";
import { web } from "./store";

/** When the vault locks itself, as the Passwords extension keeps it for this computer. */
interface LockChoice {
  /** Minutes; `browser`: not while the app runs. */
  when: number | "browser" | "never";
  /** Also with the computer, and when it sleeps. */
  onSleep: boolean;
}

const TIMES: [LockChoice["when"], string][] = [
  [5, "After 5 minutes"],
  [15, "After 15 minutes"],
  [60, "After 1 hour"],
  [240, "After 4 hours"],
  [720, "After 12 hours"],
  ["browser", "Not while Promptly is running"],
  ["never", "Never"],
];

const useStore = create<{ choice: LockChoice | null; asking: boolean }>(() => ({ choice: null, asking: false }));
export const useLock = () => useStore((s) => s.choice);

export async function loadLock() {
  const choice = await web("vault-lock");
  if (choice) useStore.setState({ choice: choice as LockChoice });
}

async function choose(args: { text?: string; on?: boolean }) {
  const choice = await web("vault-lock", args);
  if (choice) useStore.setState({ choice: choice as LockChoice });
}

/** The entries of "Lock the vault" in the browser's menu. */
export function lockEntries({ when, onSleep }: LockChoice): MenuEntry[] {
  const tick = (on: boolean) => <Check className={on ? undefined : "invisible"} />;
  const times = TIMES.some(([t]) => t === when) ? TIMES : [[when, `After ${when} minutes`] as [LockChoice["when"], string], ...TIMES];
  return [
    { label: "Lock it now", icon: tick(false), onSelect: () => void web("vault-lock-now") },
    {},
    ...times.map(([t, label]) => ({
      label,
      icon: tick(t === when),
      // A menu that closes gives the keyboard back: the question comes after that.
      onSelect: () => (t === "never" ? when !== "never" && setTimeout(() => useStore.setState({ asking: true }), 60) : void choose({ text: String(t) })),
    })),
    {},
    { label: "Also when the computer locks or sleeps", icon: tick(when !== "never" && onSleep), disabled: when === "never", onSelect: () => void choose({ on: !onSleep }) },
  ];
}

/** "Never" is asked about once: it leaves the key on this computer. */
export function AskNever() {
  const asking = useStore((s) => s.asking);
  return (
    <ConfirmDialog
      open={asking}
      onOpenChange={(open) => useStore.setState({ asking: open })}
      title="Never lock the vault?"
      description={`It stays open on this computer, also after a restart, until you lock it yourself. Anyone who gets into your ${isMac ? "Mac" : "Windows"} account can then see and use your passwords and passkeys.`}
      confirmLabel="Never lock"
      onConfirm={() => void choose({ text: "never" })}
    />
  );
}
