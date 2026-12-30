import type { ReactNode } from "react";
import { BrowserSide } from "@/features/browser";
import { useFollowSync } from "@/features/browser/devices";
import { useFollowWeb } from "@/features/browser/store";
import { useThere } from "@/features/there";
import { DeviceAsk } from "./DeviceAsk";
import { PromptlyPage } from "./PromptlyPage";
import { SideSwitch, sizedSide } from "./SideSwitch";
import { useSizeBack } from "./size";
import { promptly, useFollowPromptly } from "./store";

export { openAppSettings, promptly, projectsOn, usePromptlyStore, useProjectsOn } from "./store";

/**
 * The sides of the desktop app: the strip with the switch, over Promptly, the browser or the app's
 * own page (`children`: Projects, or only the settings while that is off). That page stays as it
 * is while another side is showing. In a browser tab there is only Projects, and no strip.
 */
export function Sides({ children }: { children: ReactNode }) {
  const state = useFollowPromptly();
  const web = useFollowWeb();
  useFollowSync();
  useSizeBack(state?.sizes ? sizedSide(state, web) : null);
  const asking = state?.lend?.projects?.asking;
  const there = useThere((s) => s.asking);
  const at = useThere((s) => s.computers.find((c) => c.id === there?.at)?.name);
  // The strip comes and goes around the children, which must not start over with it.
  return (
    <div className="flex h-full flex-col">
      {state ? <SideSwitch state={state} browser={web} /> : null}
      <div className="relative min-h-0 flex-1">
        {/* Out of sight, not gone: the browser is see-through where its pages are. */}
        <div className={web?.showing ? "invisible h-full" : "h-full"} inert={state?.showing || web?.showing ? true : undefined}>
          {children}
        </div>
        {state?.showing ? (
          <div className="absolute inset-0 z-40">
            <PromptlyPage state={state} />
          </div>
        ) : null}
        {web?.showing ? (
          <div className="absolute inset-0 z-40">
            <BrowserSide state={web} />
          </div>
        ) : null}
      </div>
      {/* Over Promptly's page nothing can be drawn: the strip says it there. */}
      {asking && !state?.showing ? (
        <DeviceAsk key={asking.id} asking={asking} answer={(yes) => promptly()?.answerDevice?.(asking.id, yes)} />
      ) : there && !state?.showing ? (
        <DeviceAsk key={there.id} asking={there} at={at} answer={there.answer} />
      ) : null}
    </div>
  );
}
