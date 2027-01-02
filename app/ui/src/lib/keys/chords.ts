/**
 * Key chords as text: modifiers and one key joined by "+", lower case.
 * Modifiers: `mod` (Ctrl on Windows and Linux, ⌘ on macOS), `ctrl`, `alt`, `shift`, `meta`.
 * Keys: letters, digits, and names as in `KeyboardEvent.key` lower-cased: `enter`, `escape`,
 * `arrowup`, `f2`, `,`, `/`, `` ` ``, `backspace`, `space`.
 * Examples: "mod+k", "mod+shift+p", "alt+1", "escape".
 */

export const isMac: boolean =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

/** The key that opens a link behind the page, and that the browser's shortcuts begin with. */
export const held = (e: { ctrlKey: boolean; metaKey: boolean }): boolean => (isMac ? e.metaKey : e.ctrlKey);

/** "mod+shift+t" as a person reads it: "Ctrl+Shift+T", or "⇧⌘T". */
export const keyText = (chord: string): string => formatChord(chord).join(isMac ? "" : "+");

export interface ParsedChord {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  key: string;
}

export function parseChord(chord: string): ParsedChord | null {
  const parts = chord
    .toLowerCase()
    .split("+")
    .map((p) => p.trim());
  // "mod++" means the plus key.
  if (chord.endsWith("++")) parts.splice(parts.length - 2, 2, "+");
  const out: ParsedChord = { ctrl: false, alt: false, shift: false, meta: false, key: "" };
  for (const p of parts) {
    if (p === "mod") {
      if (isMac) out.meta = true;
      else out.ctrl = true;
    } else if (p === "ctrl" || p === "control") out.ctrl = true;
    else if (p === "alt" || p === "option") out.alt = true;
    else if (p === "shift") out.shift = true;
    else if (p === "meta" || p === "cmd") out.meta = true;
    else if (p) out.key = p === "esc" ? "escape" : p;
  }
  return out.key ? out : null;
}

/** Punctuation keys by their place on the keyboard, so Shift does not change them ("mod+shift+]"). */
const PUNCTUATION: Record<string, string> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

/** The key of an event, in chord syntax (by place on the keyboard for letters, digits and punctuation). */
export function eventKey(e: Pick<KeyboardEvent, "key" | "code">): string {
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(e.code)) return e.code.slice(5);
  const p = PUNCTUATION[e.code];
  if (p) return p;
  if (e.key === " ") return "space";
  return e.key.toLowerCase();
}

export function matchesChord(e: KeyboardEvent, chord: string): boolean {
  const c = parseChord(chord);
  if (!c) return false;
  return (
    e.ctrlKey === c.ctrl && e.altKey === c.alt && e.shiftKey === c.shift && e.metaKey === c.meta && eventKey(e) === c.key
  );
}

/** The chord an event makes, for recording a new binding. `null` for a bare modifier. */
export function chordFromEvent(e: KeyboardEvent): string | null {
  const key = eventKey(e);
  if (["control", "shift", "alt", "meta"].includes(key)) return null;
  const mods: string[] = [];
  if (isMac ? e.metaKey : e.ctrlKey) mods.push("mod");
  if (isMac && e.ctrlKey) mods.push("ctrl");
  if (!isMac && e.metaKey) mods.push("meta");
  if (e.altKey) mods.push("alt");
  if (e.shiftKey) mods.push("shift");
  return [...mods, key].join("+");
}

const KEY_NAMES: Record<string, string> = {
  escape: "Esc",
  enter: "Enter",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  backspace: "⌫",
  delete: "Del",
  space: "Space",
  tab: "Tab",
};

/** The keys of a chord as this system writes them: ["Ctrl", "Shift", "K"] or ["⌘", "⇧", "K"]. */
export function formatChord(chord: string): string[] {
  const c = parseChord(chord);
  if (!c) return [];
  const out: string[] = [];
  if (isMac) {
    if (c.ctrl) out.push("⌃");
    if (c.alt) out.push("⌥");
    if (c.shift) out.push("⇧");
    if (c.meta) out.push("⌘");
  } else {
    if (c.ctrl) out.push("Ctrl");
    if (c.meta) out.push("Win");
    if (c.alt) out.push("Alt");
    if (c.shift) out.push("Shift");
  }
  out.push(KEY_NAMES[c.key] ?? (c.key.length === 1 ? c.key.toUpperCase() : c.key[0]!.toUpperCase() + c.key.slice(1)));
  return out;
}

/** True when the chord has a modifier that makes it safe to fire while typing in a field. */
export function chordWorksWhileTyping(chord: string): boolean {
  const c = parseChord(chord);
  return !!c && (c.ctrl || c.meta || c.alt || c.key === "escape" || /^f\d+$/.test(c.key));
}
