import { getShell } from "./shell";

const WEB = /^https?:/i;
const SAFE = /^(https?:|mailto:)/i;

/**
 * Opens a link outside the app: the system browser. In the desktop app through the shell
 * (http and https only; it refuses anything else), in a browser tab a new tab. Only http(s)
 * and mailto.
 */
export function openExternal(url: string): void {
  if (!SAFE.test(url)) return;
  const shell = getShell();
  if (shell) {
    if (!WEB.test(url)) return;
    // A refusal (too many links at once) is not worth an error message.
    shell.openExternal(url).catch(() => {});
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}
