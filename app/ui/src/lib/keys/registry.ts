import { useEffect, useRef, useSyncExternalStore } from "react";
import { chordWorksWhileTyping, matchesChord, parseChord } from "./chords";

/**
 * Keyboard shortcuts. An **action** is something with an id ("app.toggleSidebar") and a
 * default chord; the person can change the chord in Settings (`Settings.keybindings`, action
 * id to chord; an empty string unbinds it). A **handler** is what runs: a mounted component
 * binds one with {@link useShortcut}; when none is bound, a command with the same `shortcut`
 * (lib/commands) runs instead.
 */
export interface ActionDef {
  /** "area.verb": "app.toggleSidebar", "composer.send", "palette.open". */
  id: string;
  /** Shown in Settings and the palette. */
  title: string;
  /** Default chord, or none. */
  defaultChord?: string;
  /** For grouping in Settings ("General", "Thread", ...). */
  group?: string;
  /** Fire even while typing in a field. Default: only chords with Ctrl/⌘/Alt (or Esc). */
  whenTyping?: boolean;
  /**
   * Fire while the terminal has the focus. Default: only chords with Ctrl and Shift or Alt
   * (Ctrl+letter belongs to the shell there: Ctrl+K, Ctrl+L, Ctrl+B, ...).
   */
  inTerminal?: boolean;
}

type Handler = (e: KeyboardEvent) => void | boolean;

const actions = new Map<string, ActionDef>();
const handlers = new Map<string, Handler[]>();
let overrides: Record<string, string> = {};
let fallback: ((actionId: string) => boolean) | null = null;
let version = 0;
const listeners = new Set<() => void>();

function changed() {
  version++;
  for (const l of listeners) l();
}

/** Declares actions. Call at module load of the feature that owns them; ids must be unique. */
export function registerActions(defs: ActionDef[]): void {
  for (const d of defs) actions.set(d.id, d);
  changed();
}

export function getActions(): ActionDef[] {
  return [...actions.values()];
}

/** Applies the person's chords (`Settings.keybindings`). */
export function setKeybindingOverrides(next: Record<string, string>): void {
  overrides = next;
  changed();
}

/** The chord an action answers to now, or null. */
export function chordFor(actionId: string): string | null {
  if (actionId in overrides) return overrides[actionId] || null;
  return actions.get(actionId)?.defaultChord ?? null;
}

/** Lets the command registry run a command for an action no component handles. */
export function setShortcutFallback(fn: (actionId: string) => boolean): void {
  fallback = fn;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** The chord of an action as a hook (updates when the person rebinds it). */
export function useChord(actionId: string): string | null {
  useSyncExternalStore(subscribe, () => version);
  return chordFor(actionId);
}

/** Re-renders when actions or bindings change; returns every action. */
export function useActions(): ActionDef[] {
  useSyncExternalStore(subscribe, () => version);
  return getActions();
}

/**
 * Runs `handler` when the action's chord is pressed, while the component is mounted and
 * `enabled`. The most recently mounted handler of an action is asked first. Return `false`
 * from a handler to pass: the one mounted before it is asked, and when all pass the key goes
 * through (it is not prevented). That is how one chord serves two places, such as find in
 * the file viewer and find in the thread: each takes it only while the keyboard is there.
 */
export function useShortcut(actionId: string, handler: Handler, enabled = true): void {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    if (!enabled) return;
    const h: Handler = (e) => ref.current(e);
    const list = handlers.get(actionId) ?? [];
    list.push(h);
    handlers.set(actionId, list);
    return () => {
      const l = handlers.get(actionId);
      if (!l) return;
      const i = l.indexOf(h);
      if (i >= 0) l.splice(i, 1);
    };
  }, [actionId, enabled]);
}

/** Asks an action's handlers, the latest mounted first, until one takes the key. */
function askHandlers(list: Handler[], e: KeyboardEvent): boolean {
  for (const h of [...list].reverse()) if (h(e) !== false) return true;
  return false;
}

function isTerminalTarget(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && !!t.closest(".xterm");
}

/** In the terminal, what reaches the app: marked actions, and Ctrl with Shift or Alt. */
function firesInTerminal(def: ActionDef, chord: string): boolean {
  if (def.inTerminal !== undefined) return def.inTerminal;
  const c = parseChord(chord);
  return !!c && (c.ctrl || c.meta) && (c.shift || c.alt);
}

function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  const tag = t.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (t as HTMLInputElement).type;
    return !["checkbox", "radio", "button", "submit", "range"].includes(type);
  }
  return !!t.closest(".xterm");
}

/**
 * Runs an action as if its chord had been pressed (for a button that does the same as a
 * shortcut, like the palette's search box). True when something handled it.
 */
export function runAction(actionId: string): boolean {
  const list = handlers.get(actionId);
  if (list?.length) return askHandlers(list, new KeyboardEvent("keydown"));
  return fallback ? fallback(actionId) : false;
}

/**
 * Finds and runs the action for a key event. Exported for tests, and for the terminal, which
 * offers each key to the app before the shell gets it.
 */
export function dispatchKey(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.isComposing) return false;
  const typing = isTypingTarget(e.target);
  const terminal = isTerminalTarget(e.target);
  // AltGr (Ctrl+Alt on Windows) types a character on many keyboards ("[" , "@", "ł"): never a chord.
  if (typing && typeof e.getModifierState === "function" && e.getModifierState("AltGraph")) return false;
  for (const def of actions.values()) {
    const chord = chordFor(def.id);
    if (!chord || !matchesChord(e, chord)) continue;
    if (terminal) {
      if (!firesInTerminal(def, chord)) continue;
    } else if (typing && !(def.whenTyping ?? chordWorksWhileTyping(chord))) continue;
    const list = handlers.get(def.id);
    let handled = false;
    if (list?.length) handled = askHandlers(list, e);
    else if (fallback) handled = fallback(def.id);
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
      return true;
    }
  }
  return false;
}

let installed = false;
/** Starts listening to the keyboard (once, at boot). */
export function installKeyListener(target: Window = window): () => void {
  if (installed) return () => {};
  installed = true;
  const fn = (e: KeyboardEvent) => {
    dispatchKey(e);
  };
  target.addEventListener("keydown", fn);
  return () => {
    installed = false;
    target.removeEventListener("keydown", fn);
  };
}
