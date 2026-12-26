import { ChevronRight, Settings, Shield as Plain, ShieldOff } from "lucide-react";
import { useEffect, useState } from "react";
import { openAppSettings } from "@/features/promptly/store";
import { Button, Popover, SegmentedControl, Spinner, Switch } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { PpShield, PpShieldCall, PpShieldPage, PpWebTab } from "@/lib/shell";
import { COOKIES, LEVELS, shield, stoppedOn } from "./shieldStore";

/** What the shield in the address bar says: one line, for the eye and for a screen reader. */
export function told(s: PpShield): string {
  if (s.private) return "Most trackers are stopped, and many ads with them";
  if (!s.on) return "Ads and trackers are not blocked";
  if (s.stage === "failed") return "Ads and trackers are not blocked: the blocker did not start";
  if (s.level === 0) return s.home ? "Not used on your home network" : "Ads and trackers are not blocked here";
  if (s.stage === "starting") return "Getting ready to block ads and trackers";
  return "Ads and trackers are blocked";
}

/** The shield in the address bar, and its panel: what goes for the site in front. */
export function ShieldButton({ tab, state }: { tab: PpWebTab; state: PpShield }) {
  const [open, setOpen] = useState(false);
  const works = state.on && state.level > 0 && state.stage !== "failed";
  const windows = state.windows.length;
  const label = windows ? `${told(state)}. ${windows === 1 ? "A window was stopped" : `${windows} windows were stopped`}` : told(state);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      className="w-[21rem] p-0"
      trigger={
        <button type="button" className={cn("ib", open && "on")} title={label} aria-label={label}>
          {works ? <Plain className="i" /> : <ShieldOff className="i" />}
          {windows ? <span className="dot">{windows}</span> : null}
        </button>
      }
    >
      <Panel tab={tab} state={state} close={() => setOpen(false)} />
    </Popover>
  );
}

function Panel({ tab, state, close }: { tab: PpWebTab; state: PpShield; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const run = async (call: PpShieldCall) => {
    setBusy(true);
    await shield(call, tab.id);
    setBusy(false);
  };
  const site = state.host;
  const strong = LEVELS.find((l) => l.level === state.level);
  const works = state.on && state.level > 0;
  return (
    <div>
      <div className="flex items-center gap-3 px-4 pb-3 pt-3.5">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium" title={site}>
            {site}
          </p>
          <p className={cn("mt-0.5 text-xs", state.on && state.stage === "failed" ? "text-danger-text" : "text-fg-muted")} role="status">
            {told(state)}
          </p>
        </div>
        {busy || (state.on && state.stage === "starting") ? <Spinner size="sm" label="One moment" /> : null}
      </div>

      {state.private ? (
        <p className="border-t border-border px-4 py-3 text-xs text-fg-muted">The ad blocker itself can't run in a private window, so some ads show here. The browser's own list of trackers is used instead, at its strictest. A page can't open windows by itself.</p>
      ) : !state.on || state.stage === "failed" ? (
        <div className="border-t border-border px-4 py-3">
          <p className="mb-2.5 text-xs text-fg-muted">{state.on ? "It could not be started. Pages work as usual, with their ads." : "It is turned off for every site."}</p>
          <Button size="sm" loading={busy} onClick={() => void run({ do: "all", on: true })}>
            {state.on ? "Try again" : "Turn it on"}
          </Button>
        </div>
      ) : (
        <>
          <div className="border-t border-border px-4 py-3">
            <Line id="shield-site" label="Block ads and trackers on this site">
              <Switch id="shield-site" checked={works} disabled={busy} onChange={(on) => void run({ do: "site", site, level: on ? 2 : 0, reload: true })} />
            </Line>
            {state.home ? (
              <p className="mt-1.5 text-xs text-fg-subtle">Your own machines are left alone: there it could only get in the way.</p>
            ) : works ? (
              <>
                <SegmentedControl
                  aria-label="How much is blocked"
                  className="mt-3"
                  tone="accent"
                  value={String(state.level)}
                  onChange={(v) => void run({ do: "site", site, level: Number(v), reload: true })}
                  segments={LEVELS.map((l) => ({ value: String(l.level), label: l.label, disabled: busy }))}
                />
                <p className="mt-1.5 text-xs text-fg-subtle">{strong?.hint}</p>
              </>
            ) : null}
          </div>
          {works && state.stage === "ready" ? <Stopped key={tab.url} tab={tab} /> : null}
        </>
      )}

      {state.windows.length ? <Windows state={state} run={run} close={close} /> : null}

      {works ? (
        <div className="border-t border-border px-4 py-3">
          <Line id="shield-cookies" label="Hide cookie notices" hint="On every site. You say yes to nothing.">
            <Switch id="shield-cookies" checked={state.cookies} disabled={busy} onChange={(on) => void run({ do: "list", ids: [COOKIES], on, reload: true })} />
          </Line>
        </div>
      ) : null}

      {state.private ? null : (
        <div className="flex justify-end border-t border-border px-2.5 py-2">
          <Button variant="ghost" size="sm" icon={<Settings />} onClick={() => (close(), openAppSettings("browser-shield"))}>
            Settings
          </Button>
        </div>
      )}
    </div>
  );
}

function Line({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <label htmlFor={id}>{label}</label>
        {hint ? <p className="text-xs text-fg-subtle">{hint}</p> : null}
      </div>
      {children}
    </div>
  );
}

/** What was stopped here, as far as the engine can tell: it can be more, so it says "at least",
 *  and says nothing rather than none. */
function Stopped({ tab }: { tab: PpWebTab }) {
  const [page, setPage] = useState<PpShieldPage | null>(null);
  const [open, setOpen] = useState(false);
  const { id, loading } = tab;
  // Again when the page has come in, while this is open.
  useEffect(() => {
    let gone = false;
    void stoppedOn(id).then((p) => !gone && p && setPage(p));
    return () => void (gone = true);
  }, [id, loading]);
  if (!page?.count) return null;
  return (
    <div className="border-t border-border px-2.5 py-2">
      <button type="button" aria-expanded={open} className="focus-ring flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-hover" onClick={() => setOpen(!open)}>
        <span className="flex-1">
          At least <b className="font-semibold tabular-nums">{page.count}</b> stopped on this page
        </span>
        <ChevronRight className={cn("size-4 text-fg-subtle transition-transform", open && "rotate-90")} />
      </button>
      {open ? (
        <ul aria-label="Where they came from" className="mt-1 max-h-40 overflow-y-auto px-1.5 pb-1 text-xs text-fg-muted">
          {page.from.map((host) => (
            <li key={host} className="truncate py-0.5" title={host}>
              {host}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Windows the page opened by itself. They were stopped, and can be opened after all. */
function Windows({ state, run, close }: { state: PpShield; run: (call: PpShieldCall) => Promise<void>; close: () => void }) {
  return (
    <div className="border-t border-border px-4 py-3">
      <p>{state.windows.length === 1 ? "This page tried to open a window" : `This page tried to open ${state.windows.length} windows`}</p>
      <ul className="mt-1 max-h-28 overflow-y-auto">
        {state.windows.map((url, at) => (
          <li key={at} className="flex items-center gap-2 py-0.5">
            <span className="min-w-0 flex-1 truncate text-xs text-fg-muted" title={url}>
              {url.replace(/^https?:\/\/(www\.)?/, "")}
            </span>
            <Button variant="ghost" size="sm" aria-label={`Open ${url}`} onClick={() => (close(), void run({ do: "window", at }))}>
              Open
            </Button>
          </li>
        ))}
      </ul>
      <Button size="sm" className="mt-1.5" onClick={() => void run({ do: "windows", site: state.host, on: true })}>
        {state.private ? "Allow on this site in this window" : "Always allow on this site"}
      </Button>
    </div>
  );
}
