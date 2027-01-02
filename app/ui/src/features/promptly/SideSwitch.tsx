import { ArrowLeft, House, RotateCw, Settings } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { badgeCount } from "@/app/desktop";
import { BrowserTools } from "@/features/browser";
import { useWebStore, web } from "@/features/browser/store";
import { RailButton } from "@/features/browser/TabList";
import { handle, WindowButtons } from "@/features/browser/TopBar";
import { BrowserLogo, Logo, PromptlyLogo } from "@/components/Logo";
import { Button } from "@/components/ui";
import { useRoute } from "@/app/router";
import { cn } from "@/lib/cn";
import { isMac } from "@/lib/keys/chords";
import { getShell, type PpPromptlyState, type PpWebState } from "@/lib/shell";
import { only, useHolds } from "@/lib/windows";
import { useThere } from "@/features/there/store";
import { useThreadsStore } from "@/stores/threads";
import { BAR, UpdateBar, UpdateHint, useUpdateBar } from "@/features/updates";
import { leaveAppSettings, openAppSettings, promptly, usePromptlyStore } from "./store";
import { SizeNote, useRowSize, type Sized } from "./size";
import { SideName, Switch, type SideChoice } from "./Switch";
import "@/features/browser/browser.css";

type Side = "promptly" | "projects" | "browser" | "settings";

/**
 * The top row of the desktop app, which is also the window's title bar: the switch between
 * Promptly, Projects when that is on, and the Browser. Over Promptly the shell lays the server's page right below
 * it, and so has to know how high it is (`promptly/layout.rs`); nothing here may open downwards
 * there. In the browser's one-row layout the address and its buttons stand here too, and the
 * switch keeps its place on every side. So it does with the tabs over the whole height, where the
 * browser's own row starts beside the tabs' and the switch is only icons, above the tabs.
 *
 * In a window for one side only there is no switch: its name stands there, or in the browser's
 * one-row layout nothing, and beside the settings the way back.
 */
export function SideSwitch({ state, browser }: { state: PpPromptlyState; browser: PpWebState | null }) {
  const waiting = useThreadsStore((s) => badgeCount(Object.values(s.byId)));
  const { layout, side: at, rail } = useWebStore((s) => s.look);
  const browsing = !!browser?.showing;
  const projects = state.projects_on ?? true;
  const route = useRoute();
  const alone = usePromptlyStore((s) => s.alone !== null) && route.name === "settings";
  const own = only();
  const here = useHolds("projects");
  const side: Side = browsing ? "browser" : state.showing ? "promptly" : projects && here && !alone ? "projects" : "settings";
  const ready = state.showing && state.status === "ready";
  const there = useThere((s) => s.asking);
  const asking = state.showing ? (state.lend?.projects?.asking ?? there) : null;
  const tall = !!browser && layout === "tall";
  const row = tall || (!!browser && layout === "row");
  const height = row ? 46 : 40;
  const bar = useUpdateBar();
  const whole = height + (bar ? BAR : 0);
  const zoom = useRowSize(state.scale);
  // The browser says its size in the address box, where there is one.
  const sized = sizedSide(state, browser) ?? (layout === "side" && rail ? "browser" : null);
  useEffect(() => void web("strip", { height: whole }), [whole]);

  /** False when this window stays as it is. */
  const to = (value: Side): boolean => {
    // In a window of its own: that one comes forward.
    if (value === "projects" && state.apart?.includes("projects")) return void getShell()?.apart?.("projects"), false;
    if (value === "projects") leaveAppSettings();
    void (value === "browser" ? web("show") : promptly()?.show(value === "promptly"));
    return value === "projects" || !state.apart?.includes(value as "promptly" | "browser");
  };
  const apart = (v: "promptly" | "projects" | "browser") => (state.apart?.includes(v) ? "In a window of its own" : undefined);
  const sides: SideChoice<Side>[] = [{ value: "promptly", label: "Promptly", icon: <PromptlyLogo className="size-4" />, count: side === "promptly" ? 0 : state.unread, what: "unread", title: apart("promptly") }];
  if (projects) sides.push({ value: "projects", label: "Projects", icon: <Logo className="size-4" />, count: side === "projects" ? 0 : waiting, what: "waiting for you", title: apart("projects") });
  if (browser) sides.push({ value: "browser", label: "Browser", icon: <BrowserLogo className="size-4" />, title: apart("browser") });
  const mine = sides.find((s) => s.value === own);
  const pick = own ? (
    side === "settings" ? (
      <Button variant="ghost" size="sm" icon={<ArrowLeft />} onClick={() => to(own)}>
        Back to {own === "browser" ? "the browser" : mine?.value === "projects" ? "Projects" : "Promptly"}
      </Button>
    ) : browsing ? null : (
      <span className="only" data-handle>
        {mine?.icon}
        {mine ? <SideName {...mine} /> : null}
      </span>
    )
  ) : (
    <Switch<Side> sides={sides} value={side === "settings" ? null : side} onChange={to} small={tall} />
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
      {sized && state.sizes ? <SizeNote side={sized} percent={state.sizes[sized]} /> : null}
      {ready ? (
        <>
          <Tool label="Go to Promptly's start page" icon={<House className="i" />} onClick={() => void promptly()?.home()} />
          <Tool label="Load the page again" icon={<RotateCw className="i" />} onClick={() => void promptly()?.reload()} />
        </>
      ) : null}
      {side === "projects" ? null : <UpdateHint onOpen={() => openAppSettings("about")} />}
      {/* In the browser's one-row layout they are in its menu. */}
      <Tool label="The app's settings" on={side === "settings"} icon={<Settings className="i" />} onClick={() => openAppSettings("general", side !== "projects")} />
    </>
  );
  const ctl = browser ? <WindowButtons maximised={browser.maximised} /> : null;
  if (tall && browsing) {
    // The tabs' column goes up to the top of the window, and the rest begins beside it.
    const narrow = rail && at === "left";
    const corner =
      rail && at === "right" ? null : (
        <div className={cn("corner", narrow && "narrow")} data-handle>
          {at === "left" && !rail ? pick : null}
          {at === "left" && pick && !rail ? <span className="sp" data-handle /> : null}
          <RailButton />
          <span className={cn("sp", narrow && "hidden")} data-handle />
          {at === "right" ? ctl : null}
        </div>
      );
    return (
      <Row zoom={zoom}>
        <header className={cn("strip tall", at, isMac && getShell() && "mac", rail && "slim")} style={{ height }} data-handle {...handle}>
          {at === "left" ? corner : null}
          <div className={cn("over", !corner && "whole")} data-handle>
            {at === "right" || rail ? pick : null}
            <BrowserTools state={browser} />
            {at === "left" || !corner ? ctl : null}
          </div>
          {at === "right" ? corner : null}
        </header>
        <UpdateBar />
      </Row>
    );
  }
  return (
    <Row zoom={zoom}>
      <header className={cn("strip", isMac && getShell() && "mac", row && "row", !browsing && "line", tall && at === "left" && rail && "past")} style={{ height }} data-handle {...handle}>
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
    </Row>
  );
}

/** Whose size this page has now. In the browser its pages have one, and nothing here. */
export const sizedSide = (state: PpPromptlyState, browser: PpWebState | null): Sized | null => (browser?.showing ? null : state.showing ? "promptly" : "projects");

/** The row is as large as the window's other parts, however large what lies under it is shown. */
const Row = ({ zoom, children }: { zoom: number; children: ReactNode }) => (
  <div className="relative z-[41] flex-none" style={{ zoom }}>
    {children}
  </div>
);

function Tool({ label, icon, on, onClick }: { label: string; icon: ReactNode; on?: boolean; onClick: () => void }) {
  return (
    <button type="button" className={cn("ib", on && "on")} title={label} aria-label={label} aria-pressed={on} onClick={onClick}>
      {icon}
    </button>
  );
}
