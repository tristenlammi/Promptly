import { Globe, House, RotateCw } from "lucide-react";
import { badgeCount } from "@/app/desktop";
import { web } from "@/features/browser/store";
import { Logo, PromptlyLogo } from "@/components/Logo";
import { Button, SegmentedControl } from "@/components/ui";
import { plural } from "@/lib/format";
import type { PpPromptlyState } from "@/lib/shell";
import { useThreadsStore } from "@/stores/threads";
import { promptly } from "./store";

type Side = "promptly" | "projects" | "browser";

/**
 * The strip at the very top of the desktop app: the switch between Promptly and Projects. It is
 * exactly 40 pixels high, because the shell lays the Promptly server's page right below it
 * (`STRIP` in `promptly/layout.rs`). Nothing here may open downwards (a menu, a tooltip): that
 * page would cover it.
 */
export function SideSwitch({ state, browsing = false }: { state: PpPromptlyState; browsing?: boolean }) {
  const waiting = useThreadsStore((s) => badgeCount(Object.values(s.byId)));
  const side: Side = browsing ? "browser" : state.showing ? "promptly" : "projects";
  const ready = state.showing && state.status === "ready";
  const asking = state.showing ? state.lend?.projects?.asking : null;
  return (
    <header className="grid h-[40px] shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-border bg-sidebar px-2">
      <div className="min-w-0 truncate pl-1 text-xs text-fg-subtle" role="status">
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
      <SegmentedControl<Side>
        aria-label="Promptly, Projects or Browser"
        value={side}
        onChange={(to) => void (to === "browser" ? web("show") : promptly()?.show(to === "promptly"))}
        segments={[
          {
            value: "promptly",
            label: <Name text="Promptly" count={state.showing ? 0 : state.unread} what="unread" />,
            icon: <PromptlyLogo />,
          },
          { value: "projects", label: <Name text="Projects" count={state.showing || browsing ? waiting : 0} what="waiting for you" />, icon: <Logo /> },
          { value: "browser", label: "Browser", icon: <Globe /> },
        ]}
      />
      <div className="flex justify-end gap-0.5">
        {ready ? (
          <>
            <Button variant="ghost" size="sm" title="Go to Promptly's start page" aria-label="Go to Promptly's start page" icon={<House />} onClick={() => void promptly()?.home()} />
            <Button variant="ghost" size="sm" title="Load the page again" aria-label="Load the page again" icon={<RotateCw />} onClick={() => void promptly()?.reload()} />
          </>
        ) : null}
      </div>
    </header>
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
