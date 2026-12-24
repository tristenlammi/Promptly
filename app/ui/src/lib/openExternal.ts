import { getShell, type PpWebState } from "./shell";

const WEB = /^https?:/i;
const SAFE = /^(https?:|mailto:)/i;

/** Set by the browser side: while it shows, links open in it. */
export const inBrowser: { open: ((url: string) => boolean) | null } = { open: null };

/** Opens a link in the browser side when that is what the person is looking at. */
export function openLink(state: PpWebState | null, url: string, web: (op: string, args: { text: string; chat?: string }) => unknown): boolean {
  if (!state?.showing) return false;
  const chat = state.tabs.find((t) => t.id === state.active)?.place ?? undefined;
  void web("new", { text: url, chat });
  return true;
}

/**
 * Opens a link outside the app: the system browser. In the desktop app through the shell
 * (http and https only; it refuses anything else), in a browser tab a new tab. Only http(s)
 * and mailto.
 */
export function openExternal(url: string): void {
  if (!SAFE.test(url)) return;
  const shell = getShell();
  if (shell) {
    if (!WEB.test(url) || inBrowser.open?.(url)) return;
    // A refusal (too many links at once) is not worth an error message.
    shell.openExternal(url).catch(() => {});
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}
