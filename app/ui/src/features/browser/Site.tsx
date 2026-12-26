import { ChevronRight, Lock, LockOpen, Minus, Plus, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, Popover, Select } from "@/components/ui";
import { cn } from "@/lib/cn";
import { getShell, shellError, type PpSites, type PpWebTab } from "@/lib/shell";
import { openAppSettings } from "@/features/promptly/store";
import { ASKED } from "./permissions";
import { hostOf, useWebStore, web } from "./store";

/** Is what goes to and from this page closed to others on the way? */
export type Safety = "closed" | "open" | "exposed";
export const safety = (tab: PpWebTab): Safety => (tab.exposed || tab.trouble?.kind === "unsafe" ? "exposed" : tab.url.startsWith("https:") ? "closed" : "open");

const SAYS: Record<Safety, string> = {
  closed: "What you send to this site is private on the way there.",
  open: "This site does not protect what you send to it. Do not type a password here.",
  exposed: "You let this site pass although its certificate does not hold. Somebody in between could read along.",
};

/** The lock in the address bar, and what there is to know and to set about the site. */
export function SiteButton({ tab }: { tab: PpWebTab }) {
  const [open, setOpen] = useState(false);
  const how = safety(tab);
  const Icon = how === "closed" ? Lock : how === "open" ? LockOpen : ShieldAlert;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      className="w-80 p-0"
      trigger={
        <button type="button" className={cn("site", how === "exposed" && "bad")} title="About this site" aria-label={how === "exposed" ? "About this site: not private" : "About this site"}>
          <Icon className="i" />
        </button>
      }
    >
      <About tab={tab} how={how} close={() => setOpen(false)} />
    </Popover>
  );
}

function About({ tab, how, close }: { tab: PpWebTab; how: Safety; close: () => void }) {
  const own = useWebStore((s) => !!s.state?.server && tab.url.startsWith(`${s.state.server}/`));
  const [asks, setAsks] = useState<PpSites | null>(null);
  const [sure, setSure] = useState(false);
  const [error, setError] = useState("");
  const origin = new URL(tab.url).origin;
  useEffect(() => {
    let gone = false;
    void web("sites").then((s) => !gone && setAsks((s as PpSites | undefined) ?? null));
    return () => void (gone = true);
  }, [origin]);
  const answers = asks?.sites?.filter((s) => s.site.replace(/\/$/, "") === origin) ?? [];
  const answer = async (kind: string, on?: boolean) => {
    try {
      setAsks((await getShell()?.web?.("sites-answer", { text: origin, kind, ...(on === undefined ? {} : { on }) })) as PpSites);
    } catch (e) {
      setError(shellError(e));
    }
  };
  return (
    <div>
      <div className="px-4 pb-3 pt-3.5">
        <p className="truncate font-medium">{hostOf(tab.url)}</p>
        <p className={cn("mt-1 text-xs", how === "closed" ? "text-fg-muted" : "text-danger-text")}>{tab.trouble?.kind === "unsafe" ? "The browser stopped this page: the site's certificate does not hold." : SAYS[how]}</p>
        {tab.exposed && !tab.trouble ? (
          <Button size="sm" className="mt-2.5" onClick={() => (close(), void web("trust", { id: tab.id, on: false }))}>
            Stop letting it pass
          </Button>
        ) : null}
      </div>
      <div className="flex items-center border-t border-border px-4 py-2">
        <span className="flex-1">Size</span>
        <Zoom tab={tab} />
      </div>
      {answers.length ? (
        <ul className="border-t border-border px-4 py-1.5">
          {answers.map((a) => (
            <li key={a.kind} className="flex items-center gap-2 py-1">
              <span className="min-w-0 flex-1 truncate">{ASKED.find((k) => k.id === a.kind)?.short ?? a.kind}</span>
              <Select size="sm" className="w-28" aria-label={ASKED.find((k) => k.id === a.kind)?.label ?? a.kind} value={a.allow ? "yes" : "no"} onChange={(v) => void answer(a.kind, v === "ask" ? undefined : v === "yes")} options={[{ value: "yes", label: "Allowed" }, { value: "no", label: "Blocked" }, { value: "ask", label: "Ask me" }]} />
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p className="px-4 pb-2 text-xs text-danger-text">{error}</p> : null}
      <div className="flex items-center gap-1 border-t border-border px-2 py-1.5">
        {own || tab.trouble ? null : (
          <Button variant="ghost" size="sm" onClick={() => (sure ? (close(), void web("site-clear", { id: tab.id })) : setSure(true))}>
            {sure ? "Clear it, and sign me out there" : "Clear what it saved"}
          </Button>
        )}
        <span className="flex-1" />
        {sure ? null : (
          <Button variant="ghost" size="sm" onClick={() => (close(), openAppSettings("browser-sites"))}>
            All sites <ChevronRight className="size-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}

const percent = (tab: PpWebTab) => Math.round((tab.zoom || 1) * 100);

/** Smaller, how large it is now, larger. The number puts it back. */
export function Zoom({ tab }: { tab: PpWebTab | null }) {
  const off = !tab?.url || !!tab.trouble;
  const now = tab ? percent(tab) : 100;
  const by = (on?: boolean) => tab && void web("zoom", { id: tab.id, ...(on === undefined ? {} : { on }) });
  return (
    <span className="zoom" role="group" aria-label="Size of the page">
      <button type="button" title="Smaller (Ctrl+-)" aria-label="Smaller" disabled={off || now <= 25} onClick={() => by(false)}>
        <Minus />
      </button>
      <button type="button" className="n" title="Back to 100% (Ctrl+0)" aria-label={`${now}%, back to 100%`} disabled={off || now === 100} onClick={() => by()}>
        {now}%
      </button>
      <button type="button" title="Larger (Ctrl++)" aria-label="Larger" disabled={off || now >= 400} onClick={() => by(true)}>
        <Plus />
      </button>
    </span>
  );
}

/** In the address bar while the page is not as large as it is by itself. */
export function ZoomChip({ tab }: { tab: PpWebTab }) {
  if (percent(tab) === 100 || tab.trouble) return null;
  return (
    <button type="button" className="pc" title="Back to 100% (Ctrl+0)" aria-label={`Shown at ${percent(tab)}%. Back to 100%`} onClick={() => void web("zoom", { id: tab.id })}>
      {percent(tab)}%
    </button>
  );
}
