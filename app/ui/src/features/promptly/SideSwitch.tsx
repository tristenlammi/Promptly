import { ArrowLeft, House, RotateCw, Settings } from "lucide-react";
import { useEffect } from "react";
import { badgeCount } from "@/app/desktop";
import { BrowserTools } from "@/features/browser";
import { useWebStore, web } from "@/features/browser/store";
import { handle, WindowButtons } from "@/features/browser/TopBar";
import { BrowserLogo, Logo, PromptlyLogo } from "@/components/Logo";
import { Button } from "@/components/ui";
import { useRoute } from "@/app/router";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/format";
import { getShell, type PpPromptlyState, type PpWebState } from "@/lib/shell";
import { only, useHolds } from "@/lib/windows";
import { useThreadsStore } from "@/stores/threads";
import { BAR, UpdateBar, UpdateHint, useUpdateBar } from "@/features/updates";
import { leaveAppSettings, openAppSettings, promptly, usePromptlyStore } from "./store";
import "@/features/browser/browser.css";

type Side = "promptly" | "projects" | "browser" | "settings";

/**
 * The top row of the desktop app, which is also the window's title bar: the switch between
 * Promptly, Projects when that is on, and the Browser. Over Promptly the shell lays the server's page right below
 * it, and so has to know how high it is (`promptly/layout.rs`); nothing here may open downwards
 * there. In the browser's one-row layout the address and its buttons stand here too, and the
 * switch keeps its place on every side.
 *
 * In a window for one side only there is no switch: its name stands there, or in the browser's
 * one-row layout nothing, and beside the settings the way back.
 */
export function SideSwitch({ state, browser }: { state: PpPromptlyState; browser: PpWebState | null }) {
  const waiting = useThreadsStore((s) => badgeCount(Object.values(s.byId)));
  const layout = useWebStore((s) => s.look.layout);
  const browsing = !!browser?.showing;
  const projects = state.projects_on ?? true;
  const route = useRoute();
  const alone = usePromptlyStore((s) => s.alone !== null) && route.name === "settings";
  const own = only();
  const here = useHolds("projects");
  const side: Side = browsing ? "browser" : state.showing ? "promptly" : projects && here && !alone ? "projects" : "settings";
  const ready = state.showing && state.status === "ready";
  const asking = state.showing ? state.lend?.projects?.asking : null;
  const row = !!browser && layout === "row";
  const height = row ? 46 : 40;
  const bar = useUpdateBar();
  const whole = height + (bar ? BAR : 0);
  useEffect(() => void web("strip", { height: whole }), [whole]);

  const to = (value: Side) => {
    // In a window of its own: that one comes forward.
    if (value === "projects" && state.apart?.includes("projects")) return void getShell()?.apart?.("projects");
    if (value === "projects") leaveAppSettings();
    void (value === "browser" ? web("show") : promptly()?.show(value === "promptly"));
  };
  const sides: { value: Side; label: React.ReactNode; icon: React.ReactNode }[] = [
    { value: "promptly", label: <Name text="Promptly" count={side === "promptly" ? 0 : state.unread} what="unread" />, icon: <PromptlyLogo className="size-4" /> },
  ];
  if (projects) sides.push({ value: "projects", label: <Name text="Projects" count={side === "projects" ? 0 : waiting} what="waiting for you" />, icon: <Logo className="size-4" /> });
  if (browser) sides.push({ value: "browser", label: "Browser", icon: <BrowserLogo className="size-4" /> });
  const mine = sides.find((s) => s.value === own);
  const pick = own ? (
    side === "settings" ? (
      <Button variant="ghost" size="sm" icon={<ArrowLeft />} onClick={() => to(own)}>
        Back to {own === "browser" ? "the browser" : mine?.value === "projects" ? "Projects" : "Promptly"}
      </Button>
    ) : browsing ? null : (
      <span className="only" data-handle>
        {mine?.icon}
        {mine?.label}
      </span>
    )
  ) : (
    <div role="radiogroup" aria-label="Which side of the app" className="switch">
      {sides.map((s) => (
        <button key={s.value} type="button" role="radio" aria-checked={side === s.value} title={s.value !== "settings" && state.apart?.includes(s.value) ? "In a window of its own" : undefined} className={cn(side === s.value && "on")} onClick={() => to(s.value)}>
          {s.icon}
          {s.label}
        </button>
      ))}
    </div>
  );
  const says = (
    <div className="min-w-0 truncate px-2 text-xs text-fg-subtle" role="status">
      {asking ? (
        <span className="flex items-center gap-2 text-fg">
          <span className="min-w-0 truncate">{asking.name} asks to open your projects</span>
          <Button size="sm" variant="primary" onClick={() => void promptly()?.show(false)}>
            See
          </Button>
        </span>
      ) : ready && state.signing_in_at ? (
        `Signing in at ${state.signing_in_at}`
      ) : null}
    </div>
  );
  const tools = (
    <>
      {ready ? (
        <>
          <Button variant="ghost" size="sm" title="Go to Promptly's start page" aria-label="Go to Promptly's start page" icon={<House />} onClick={() => void promptly()?.home()} />
          <Button variant="ghost" size="sm" title="Load the page again" aria-label="Load the page again" icon={<RotateCw />} onClick={() => void promptly()?.reload()} />
        </>
      ) : null}
      {side === "projects" ? null : <UpdateHint onOpen={() => openAppSettings("about")} />}
      {/* In the browser's one-row layout they are in its menu. */}
      <Button variant="ghost" size="sm" title="The app's settings" aria-label="The app's settings" aria-pressed={side === "settings"} icon={<Settings />} onClick={() => openAppSettings("general", side !== "projects")} />
    </>
  );
  const ctl = browser ? <WindowButtons maximised={browser.maximised} /> : null;
  return (
    <>
      <header className={cn("strip", row && "row", !browsing && "line")} style={{ height }} data-handle {...handle}>
        {row ? (
          <>
            {pick}
            {pick ? <span className="gap" data-handle /> : null}
            {browsing && browser ? (
              <BrowserTools state={browser} />
            ) : (
              <>
                <span className="half" data-handle>
                  {says}
                </span>
                {tools}
              </>
            )}
            {ctl}
          </>
        ) : (
          <>
            <span className="half" data-handle>
              {says}
            </span>
            {pick}
            <span className="half end" data-handle>
              {tools}
              {ctl}
            </span>
          </>
        )}
      </header>
      <UpdateBar />
    </>
  );
}

/** A side's name, with a dot when something came up on it while the other was showing. */
function Name({ text, count, what }: { text: string; count: number; what: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {text}
      {count > 0 ? (
        <>
          <span aria-hidden className="size-1.5 rounded-full bg-accent" />
          <span className="sr-only">
            , {plural(count, "thing")} {what}
          </span>
        </>
      ) : null}
    </span>
  );
}
