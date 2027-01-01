import { isMac, parseChord } from "./chords";

/**
 * Chords the system or a browser tab keeps for itself, so the person is told before choosing
 * one (Settings → Keyboard). The app's defaults avoid the system ones; the browser-tab ones
 * work in the desktop app and only matter when the UI runs in a browser during development.
 */

function norm(chord: string): string | null {
  const c = parseChord(chord);
  if (!c) return null;
  return [c.ctrl && "ctrl", c.alt && "alt", c.shift && "shift", c.meta && "meta", c.key].filter(Boolean).join("+");
}

const SYSTEM: Record<string, string> = {
  "alt+f4": "Closes the window on Windows and Linux.",
  "alt+tab": "Switches windows on Windows and Linux.",
  "alt+space": "Opens the window menu on Windows and Linux.",
  "ctrl+escape": "Opens the Start menu on Windows.",
  "ctrl+shift+escape": "Opens the Task Manager on Windows.",
  "ctrl+alt+delete": "Belongs to the system.",
  "ctrl+alt+t": "Opens a terminal on Ubuntu and other Linux desktops.",
  "ctrl+alt+l": "Locks the screen on many Linux desktops.",
  "ctrl+alt+d": "Shows the desktop on some Linux desktops.",
  "ctrl+alt+arrowup": "Switches workspaces on some Linux desktops.",
  "ctrl+alt+arrowdown": "Switches workspaces on some Linux desktops.",
  "ctrl+alt+arrowleft": "Switches workspaces on many Linux desktops.",
  "ctrl+alt+arrowright": "Switches workspaces on many Linux desktops.",
  "alt+f1": "Opens the applications menu on some Linux desktops.",
  "alt+f2": "Opens the run dialog on some Linux desktops.",
  "alt+f7": "Moves the window on some Linux desktops.",
  "alt+f8": "Resizes the window on some Linux desktops.",
  "alt+arrowleft": "Goes back a page in a browser and in the app's web view.",
  "alt+arrowright": "Goes forward a page in a browser and in the app's web view.",
};

/** On a Mac. What is in the menu at the top of the screen never reaches the page (`menubar.rs`). */
const MAC: Record<string, string> = {
  "meta+q": "Quits the app.",
  "meta+w": "Closes the window.",
  "meta+h": "Hides the app.",
  "alt+meta+h": "Hides the other apps.",
  "meta+m": "Minimises the window.",
  "meta+p": "Prints.",
  "meta+r": "Reloads Promptly.",
  "meta+1": "Shows Promptly.",
  "meta+2": "Shows Projects.",
  "meta+0": "Shows everything at its actual size.",
  "meta+=": "Zooms in.",
  "meta+-": "Zooms out.",
  "ctrl+meta+f": "Makes the window fill the screen.",
  "meta+tab": "Switches apps.",
  "meta+`": "Switches the app's windows.",
  "meta+space": "Opens Spotlight.",
  "alt+meta+escape": "Opens Force Quit.",
  "ctrl+meta+q": "Locks the screen.",
  "shift+meta+3": "Takes a picture of the screen.",
  "shift+meta+4": "Takes a picture of a part of the screen.",
  "shift+meta+5": "Opens the screenshot tools.",
  "ctrl+arrowup": "Opens Mission Control.",
  "ctrl+arrowleft": "Goes to the space on the left.",
  "ctrl+arrowright": "Goes to the space on the right.",
};

const BROWSER_TAB: Record<string, string> = {
  "ctrl+n": "In a browser tab this opens a new window; it works in the desktop app.",
  "ctrl+shift+n": "In a browser tab this opens a private window; it works in the desktop app.",
  "ctrl+t": "In a browser tab this opens a new tab; it works in the desktop app.",
  "ctrl+shift+t": "In a browser tab this reopens a closed tab; it works in the desktop app.",
  "ctrl+w": "In a browser tab this closes the tab; it works in the desktop app.",
  "ctrl+shift+w": "In a browser tab this closes the window; it works in the desktop app.",
  "ctrl+tab": "In a browser tab this switches tabs; it works in the desktop app.",
  "ctrl+pageup": "In a browser tab this switches tabs; it works in the desktop app.",
  "ctrl+pagedown": "In a browser tab this switches tabs; it works in the desktop app.",
};

/** Why a chord may not reach the app, or null. Any chord with the Windows/Super key is the system's. */
export function reservedNote(chord: string | null | undefined): { level: "system" | "browser"; text: string } | null {
  if (!chord) return null;
  const n = norm(chord);
  if (!n) return null;
  if (isMac) return MAC[n] ? { level: "system", text: MAC[n] } : null;
  if (parseChord(chord)?.meta && !/Mac/i.test(typeof navigator !== "undefined" ? navigator.platform : ""))
    return { level: "system", text: "The Windows (Super) key belongs to the system." };
  // On Windows Ctrl+Alt is AltGr, which types characters on many keyboards; the app lets
  // those through to text fields, so such a chord works everywhere but while typing them.
  const sys = SYSTEM[n];
  if (sys) return { level: "system", text: sys };
  const tab = BROWSER_TAB[n];
  if (tab) return { level: "browser", text: tab };
  return null;
}
