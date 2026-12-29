import { roles, type Colours, type Roles } from "./palette";

/**
 * Lays a theme over `styles/tokens.css`. Its rules are for light and dark at once, so what turns `html.dark`
 * on or off needs to know nothing of it. Used by Promptly itself and by the vault's page, which
 * shares nothing else with it: this imports no store.
 */

/** By the names of design/tokens.json: the older ones (`--bg`, `--surface`) point at these. */
const names = (r: Roles, dark: boolean): Record<string, string> => ({
  ground: r.frame,
  sheet: r.back,
  card: r.panel,
  over: r.over,
  inset: r.inset,
  "inset-strong": r.inset2,
  border: `rgb(${r.line} / 0.18)`,
  "border-strong": `rgb(${r.line} / 0.34)`,
  line: `rgb(${r.line} / 0.13)`,
  text: r.fg,
  "text-muted": r.fgMuted,
  "text-subtle": r.fgSubtle,
  "text-disabled": r.fgDisabled,
  accent: r.accent,
  "accent-hover": r.accentHover,
  "accent-text": r.accentText,
  "accent-soft": `rgb(${r.accentRgb} / ${dark ? 0.14 : 0.12})`,
  selection: `rgb(${r.accentRgb} / ${dark ? 0.32 : 0.24})`,
});

export function sheetOf(colours: Colours): string {
  return (["light", "dark"] as const)
    .map((mode) => {
      const r = roles(colours, mode);
      if (!r) return "";
      const all = Object.entries(names(r, mode === "dark")).map(([k, v]) => `--${k}:${v}`);
      return `html${mode === "dark" ? ".dark" : ":not(.dark)"}{${all.join(";")}}`;
    })
    .join("");
}

/** What a phone and an installed app draw around the page. As in index.html when nothing is chosen. */
function around(colours: Colours) {
  const [light, dark] = [roles(colours, "light"), roles(colours, "dark")];
  for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"][media]')) m.content = m.media.includes("dark") ? (dark?.back ?? "#1C1917") : (light?.accent ?? "#D97757");
}

export function wear(colours: Colours): void {
  const css = sheetOf(colours);
  let at = document.getElementById("theme-colours");
  if (!at) {
    if (!css) return;
    at = document.createElement("style");
    at.id = "theme-colours";
    document.head.append(at);
  }
  if (at.textContent === css) return;
  at.textContent = css;
  around(colours);
}

/** Where the colours are kept on this device, for the first moment and for the vault's page. Apart
 *  from `promptly.theme`, which the vault's page writes as well. */
const KEY = "promptly.colours";

export function readKept(): unknown {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}

export function keep(colours: Colours): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(colours));
  } catch {
    /* storage blocked: the account has it */
  }
}
