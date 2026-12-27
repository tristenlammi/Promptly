import { authApi } from "@/api/auth";
import { useAuthStore } from "@/store/authStore";
import { applyTheme, useThemeStore, type Theme } from "@/store/themeStore";
import { coloursOf, type Colours } from "./palette";

/** The theme follows the person: chosen on one device, it is on all of them. */

type Choice = { theme_mode?: Theme; theme_colours?: Colours };

let unsent: Choice = {};
let timer = 0;

/** A colour that is dragged about is sent once it is let go. */
function send() {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    const what = unsent;
    unsent = {};
    // Not reached: it holds here, and the next choice brings it along.
    void authApi.updatePreferences(what).catch(() => (unsent = { ...what, ...unsent }));
  }, 500);
}

export function chooseTheme(to: { mode?: Theme; colours?: Colours }): void {
  const store = useThemeStore.getState();
  if (to.mode) store.setTheme(to.mode);
  if (to.colours) store.setColours(to.colours);
  applyTheme();
  const { user, patchSettings } = useAuthStore.getState();
  if (!user) return;
  const what: Choice = { ...(to.mode ? { theme_mode: to.mode } : {}), ...(to.colours ? { theme_colours: to.colours } : {}) };
  patchSettings(what);
  unsent = { ...unsent, ...what };
  send();
}

/** What the account has. Without a choice of light or dark there, this device keeps its own. */
export function takeUp(settings: { theme_mode?: unknown; theme_colours?: unknown } | null | undefined): void {
  if (!settings) return;
  const store = useThemeStore.getState();
  const mode = settings.theme_mode;
  if ((mode === "light" || mode === "dark" || mode === "system") && mode !== store.theme) store.setTheme(mode);
  const colours = coloursOf(settings.theme_colours);
  if (JSON.stringify(colours) !== JSON.stringify(store.colours)) store.setColours(colours);
  applyTheme();
}
