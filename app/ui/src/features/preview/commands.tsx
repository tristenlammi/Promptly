import { Globe, MousePointerClick, RotateCw } from "lucide-react";
import { parseHash } from "@/app/router";
import { showRightTab } from "@/app/layout";
import { registerCommand } from "@/lib/commands";
import { getShell } from "@/lib/shell";
import { useSettingsStore } from "@/stores/settings";
import { isAway } from "@/lib/away";
import { requestAddressFocus, requestOpen, requestPick, requestReload } from "./bus";
import { rememberedFor } from "./remember";
import { isPreviewable } from "./url";

function openThread(): string | null {
  const r = parseHash(window.location.hash);
  return r.name === "thread" ? r.threadId : null;
}

/** Shows a link's address in the preview of the thread on screen, when it is one to show there. */
export function openInPreview(url: string): boolean {
  const thread = openThread();
  if (!thread || isAway() || !isPreviewable(url)) return false;
  requestOpen(thread, url);
  showRightTab("preview", { toggle: false });
  return true;
}

/** The panel's commands, for the life of the app (the panel itself mounts only when shown). */
export function registerPreviewCommands(): () => void {
  const offs = [
    registerCommand({
      id: "preview.openAddress",
      title: "Preview: open address…",
      group: "Preview",
      keywords: ["browser", "localhost", "dev server", "url"],
      icon: <Globe />,
      when: () => openThread() !== null,
      run: () => {
        showRightTab("preview", { toggle: false });
        requestAddressFocus();
      },
    }),
    registerCommand({
      id: "preview.reload",
      title: "Preview: reload",
      group: "Preview",
      keywords: ["refresh", "browser"],
      icon: <RotateCw />,
      when: () => {
        const t = openThread();
        return t !== null && rememberedFor(useSettingsStore.getState().settings?.ui, t) !== null;
      },
      run: () => {
        showRightTab("preview", { toggle: false });
        requestReload();
      },
    }),
    registerCommand({
      id: "preview.pick",
      title: "Preview: pick an element to tell the agent about",
      group: "Preview",
      keywords: ["select", "inspect", "element", "point", "click"],
      icon: <MousePointerClick />,
      when: () => {
        const t = openThread();
        return t !== null && rememberedFor(useSettingsStore.getState().settings?.ui, t) !== null;
      },
      run: () => {
        showRightTab("preview", { toggle: false });
        // The panel may only now be drawn, and its page still loading.
        setTimeout(requestPick, 50);
      },
    }),
    registerCommand({
      id: "browser.show",
      title: "Browser: show the browser window",
      group: "Preview",
      keywords: ["web", "internet", "site", "page"],
      icon: <Globe />,
      when: () => !!getShell()?.browser,
      run: () => {
        void getShell()?.browser?.show();
      },
    }),
  ];
  return () => offs.forEach((off) => off());
}
