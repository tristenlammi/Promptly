import type { ReactNode } from "react";
import { DeviceAsk } from "./DeviceAsk";
import { PromptlyPage } from "./PromptlyPage";
import { SideSwitch } from "./SideSwitch";
import { useFollowPromptly } from "./store";

export { promptly, usePromptlyStore } from "./store";

/**
 * The two sides of the desktop app: the strip with the switch, over Projects (`children`) or
 * Promptly. Projects stays as it is while Promptly is showing. In a browser tab there is only
 * Projects, and no strip.
 */
export function Sides({ children }: { children: ReactNode }) {
  const state = useFollowPromptly();
  const asking = state?.lend?.projects?.asking;
  // The strip comes and goes around the children, which must not start over with it.
  return (
    <div className="flex h-full flex-col">
      {state ? <SideSwitch state={state} /> : null}
      <div className="relative min-h-0 flex-1">
        <div className="h-full" inert={state?.showing ? true : undefined}>
          {children}
        </div>
        {state?.showing ? (
          <div className="absolute inset-0 z-40">
            <PromptlyPage state={state} />
          </div>
        ) : null}
      </div>
      {/* Over Promptly's page nothing can be drawn: the strip says it there. */}
      {asking && !state?.showing ? <DeviceAsk key={asking.id} asking={asking} /> : null}
    </div>
  );
}
