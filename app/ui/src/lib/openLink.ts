import { openExternal } from "./openExternal";

/** Shows an address in the app itself; false when it is not one the app shows here and now. */
type InApp = (url: string) => boolean;

let inApp: InApp = () => false;

/** The preview says how it shows an address (this file knows nothing of it). */
export function setInAppOpener(open: InApp): void {
  inApp = open;
}

/**
 * Opens a link the person clicked. One to an app running on this computer opens in the app's
 * own preview, beside the chat; anything else, or with Ctrl (or Cmd) held, in their browser.
 */
export function openLink(url: string, e?: { ctrlKey?: boolean; metaKey?: boolean }): void {
  if (!e?.ctrlKey && !e?.metaKey && inApp(url)) return;
  openExternal(url);
}
