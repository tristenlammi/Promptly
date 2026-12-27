import { KeyRound, Laptop, Send, Settings, Smartphone } from "lucide-react";
import { useEffect } from "react";
import { create } from "zustand";
import { DropdownMenu, toast, type MenuEntry } from "@/components/ui";
import { cn } from "@/lib/cn";
import { coloursOf } from "@/lib/palette";
import { getShell, type PpDevice, type PpSync, type PpSyncCall, type PpWebState, type PpWebTab } from "@/lib/shell";
import { openAppSettings } from "@/features/promptly/store";
import { LAYOUTS, setLook, useWebStore, web, type Layout, type Look } from "./store";

/** The person's own devices, and what is kept in step with them (`web/sync` in the shell). */
export const useSync = create<{ now: PpSync | null; elsewhere: boolean }>(() => ({ now: null, elsewhere: false }));

/** With profiles only the first one is kept in step (D165), and a private window never is. */
export const inStepHere = (state: PpWebState | null) => !state?.private && (state?.profile?.now ?? 0) === 0;

/** Asks the shell. What it refuses is said in a toast. */
export const sync = (call: PpSyncCall) => web("sync", { call });

const shared = ({ layout, side, marks, colours, mode }: Look) => ({ layout, side, marks, colours, mode });

/** Keeps `useSync` with what the shell says, and tells it how this browser looks. Mounted once. */
export function useFollowSync() {
  useEffect(() => {
    const shell = getShell();
    if (!shell?.web) return;
    // A shell without the browser side does not know it, and need not.
    const quietly = (call: PpSyncCall) => shell.web!("sync", { call }).catch(() => undefined);
    const now = (e: WindowEventMap["pp-shell:web-sync"]) => useSync.setState({ now: e.detail });
    const look = (e: WindowEventMap["pp-shell:web-look"]) => {
      const { layout, side, marks, colours, mode } = e.detail;
      setLook({
        ...(LAYOUTS.includes(layout as Layout) ? { layout: layout as Layout } : {}),
        ...(side === "left" || side === "right" ? { side } : {}),
        ...(typeof marks === "boolean" ? { marks } : {}),
        ...(colours ? { colours: coloursOf(colours) } : {}),
        ...(mode === "app" || mode === "system" || mode === "light" || mode === "dark" ? { mode } : {}),
      });
    };
    const came = ({ detail: d }: WindowEventMap["pp-shell:web-sent"]) =>
      void toast(`${d.tabs === 1 ? "A tab" : `${d.tabs} tabs`} from ${d.from || "another device"}${d.place ? `, in ${d.place}` : ""}`, {
        action: { label: "Show", onClick: () => void web("show").then(() => web("select", { id: d.id })) },
      });
    const unsent = (e: WindowEventMap["pp-shell:web-unsent"]) => void toast.error(e.detail.why);
    window.addEventListener("pp-shell:web-sync", now);
    window.addEventListener("pp-shell:web-look", look);
    window.addEventListener("pp-shell:web-sent", came);
    window.addEventListener("pp-shell:web-unsent", unsent);
    void quietly({ do: "look", look: shared(useWebStore.getState().look) });
    void quietly({ do: "state" }).then((s) => s && useSync.setState((had) => (had.now ? had : { now: s as PpSync })));
    const off = useWebStore.subscribe((s, was) => {
      if (JSON.stringify(shared(s.look)) !== JSON.stringify(shared(was.look))) void quietly({ do: "look", look: shared(s.look) });
    });
    return () => {
      off();
      window.removeEventListener("pp-shell:web-sync", now);
      window.removeEventListener("pp-shell:web-look", look);
      window.removeEventListener("pp-shell:web-sent", came);
      window.removeEventListener("pp-shell:web-unsent", unsent);
    };
  }, []);
}

export const DeviceIcon = ({ kind, className }: { kind: PpDevice["kind"]; className?: string }) => (kind === "phone" ? <Smartphone className={className} /> : <Laptop className={className} />);

type What = { tabs: PpWebTab[] } | { group: number };

async function send(to: PpDevice, what: What) {
  const r = (await sync({ do: "send", target: to.id, ...("tabs" in what ? { tabs: what.tabs.map((t) => t.id) } : what) })) as { sent: number; later?: boolean } | undefined;
  if (!r) return;
  if (r.later) toast(`It goes to ${to.name} when your Promptly can be reached again`);
  else toast.success(r.sent === 1 ? `Sent to ${to.name}` : `${r.sent} tabs sent to ${to.name}`);
}

/** Where a tab can be sent: the person's other devices, by name. */
export function devicesMenu(now: PpSync | null, what: What): MenuEntry[] {
  if (!now?.ready) return [{ label: "Open Passwords first", icon: <KeyRound />, onSelect: () => void web("panel", { text: "vault" }) }];
  const others = (now.devices ?? []).filter((d) => !d.current);
  return [
    ...others.map((d) => ({ label: d.name, icon: <DeviceIcon kind={d.kind} />, onSelect: () => void send(d, what) })),
    ...(others.length ? [] : [{ label: now.devices ? "No other devices yet" : "Your devices can't be reached now", disabled: true }]),
    {},
    { label: "Your devices", icon: <Settings />, onSelect: () => openAppSettings("browser-devices") },
  ];
}

/** "Send to" in a menu. Only pages of the web can go, and nothing from a private window. */
export function sendEntry(now: PpSync | null, what: What, label = "Send to"): MenuEntry[] {
  if (window.__PP_PRIVATE__) return [];
  const some = !("tabs" in what) || what.tabs.some((t) => /^https?:/.test(t.url ?? ""));
  return [some ? { label, icon: <Send />, items: devicesMenu(now, what) } : { label, icon: <Send />, disabled: true }];
}

/** Beside the address: the page in front goes to another device. */
export function SendButton({ tab }: { tab: PpWebTab | null }) {
  const now = useSync((s) => s.now);
  // Only for who has somewhere to send it.
  if (!tab || !/^https?:/.test(tab.url ?? "") || !now?.devices?.some((d) => !d.current)) return null;
  return (
    <DropdownMenu
      trigger={
        <button type="button" className={cn("ib")} title="Send this page to another device" aria-label="Send this page to another device">
          <Send className="i" />
        </button>
      }
      items={devicesMenu(now, { tabs: [tab] })}
    />
  );
}
