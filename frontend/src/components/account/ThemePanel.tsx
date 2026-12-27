import { Check, Monitor, Moon, Palette, Pipette, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useThemeStore, type Theme } from "@/store/themeStore";
import { chooseTheme } from "@/theme/choose";
import { ownFrom, THEMES, threeOf, type Colours, type Mode, type Own } from "@/theme/palette";
import { cn } from "@/utils/cn";

const MODES: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

/** One look melts into the next. */
function pick(to: Parameters<typeof chooseTheme>[0]) {
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
  const d = document as Document & { startViewTransition?: (f: () => void) => unknown };
  if (still || !d.startViewTransition) chooseTheme(to);
  else d.startViewTransition(() => chooseTheme(to));
}

/** Promptly's theme: a ready one, or the person's own colours. The same on every device. */
export function ThemePanel() {
  const theme = useThemeStore((s) => s.theme);
  const colours = useThemeStore((s) => s.colours);
  const mode: Mode = useThemeStore((s) => s.resolved());
  const own = ownFrom(colours);
  const all = [...THEMES.map((t) => ({ id: t.id, label: t.label })), { id: "own", label: "Your own" }];
  // Picked once, one's own are kept while another theme is tried.
  const choose = (id: string) => pick({ colours: id === "own" ? { name: "own", own: colours.own ?? own } : { name: id, ...(colours.own ? { own: colours.own } : {}) } });
  const paint = (part: "accent" | "back" | "panel", to: string) => {
    const next: Own = part === "accent" ? { ...own, accent: to } : { ...own, [mode]: { ...own[mode], [part]: to } };
    chooseTheme({ colours: { name: "own", own: next } });
  };
  return (
    <section className="overflow-hidden rounded-card border border-[var(--border)] bg-[var(--surface)]">
      <header className="flex items-center gap-2 border-b border-[var(--border)] px-4 py-3">
        <Palette className="h-4 w-4 text-[var(--text-muted)]" />
        <h3 className="text-sm font-semibold">Appearance</h3>
      </header>
      <div className="space-y-4 px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-[var(--text-muted)]">The same on your phone, your computer and the web.</p>
          <div role="radiogroup" aria-label="Light or dark" className="inline-flex rounded-full bg-[var(--surface-1)] p-0.5">
            {MODES.map((m) => (
              <button
                key={m.value}
                type="button"
                role="radio"
                aria-checked={theme === m.value}
                onClick={() => pick({ mode: m.value })}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition",
                  theme === m.value ? "bg-[var(--surface)] text-[var(--text)] shadow-sm dark:bg-[var(--surface-2)]" : "text-[var(--text-muted)] hover:text-[var(--text)]",
                )}
              >
                <m.icon className="h-3.5 w-3.5" />
                {m.label}
              </button>
            ))}
          </div>
        </div>
        <div role="radiogroup" aria-label="Theme" className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {all.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={colours.name === id}
              onClick={() => choose(id)}
              className={cn("group flex flex-col gap-1.5 text-left text-sm", colours.name === id ? "font-medium text-[var(--text)]" : "text-[var(--text-muted)] hover:text-[var(--text)]")}
            >
              <Picture colours={id === "own" ? { name: "own", own: colours.own ?? own } : { name: id }} mode={mode} on={colours.name === id} own={id === "own"} />
              <span className="px-0.5">{label}</span>
            </button>
          ))}
        </div>
        {colours.name === "own" && (
          <div className="motion-fade-in grid gap-3 sm:grid-cols-3">
            <Paint label="Accent" value={own.accent} onChange={(v) => paint("accent", v)} />
            <Paint label="Background" value={own[mode].back} onChange={(v) => paint("back", v)} />
            <Paint label="Panels" value={own[mode].panel} onChange={(v) => paint("panel", v)} />
            <p className="text-xs text-[var(--text-muted)] sm:col-span-3">
              The background and the panels are for {mode === "dark" ? "dark" : "light"}. {mode === "dark" ? "Light" : "Dark"} has its own. A colour that would make words hard to read is moved a little.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

/** A window in a theme's colours. */
function Picture({ colours, mode, on, own }: { colours: Colours; mode: Mode; on: boolean; own: boolean }) {
  const c = threeOf(colours, mode);
  const ink = mode === "dark" ? "#ffffff" : "#000000";
  return (
    <span
      className={cn(
        "relative block overflow-hidden rounded-lg border transition-[box-shadow,border-color] duration-200",
        on ? "border-[var(--highlight)] shadow-[0_0_0_1px_var(--highlight)]" : "border-[var(--border)] group-hover:border-[var(--text-muted)]",
      )}
    >
      <svg viewBox="0 0 160 84" aria-hidden className="block w-full">
        <rect width="160" height="84" fill={c.back} />
        <rect width="46" height="84" fill={c.panel} />
        {[0, 1, 2, 3, 4].map((i) => (
          <rect key={i} x="7" y={10 + i * 11} width={[22, 32, 26, 31, 20][i]} height="5" rx="2.5" fill={ink} opacity={i === 1 ? 0.42 : 0.17} />
        ))}
        <rect x="104" y="11" width="46" height="12" rx="6" fill={c.accent} />
        <rect x="58" y="32" width="70" height="4" rx="2" fill={ink} opacity="0.4" />
        <rect x="58" y="40" width="84" height="4" rx="2" fill={ink} opacity="0.17" />
        <rect x="58" y="48" width="62" height="4" rx="2" fill={ink} opacity="0.17" />
        <rect x="58" y="62" width="92" height="13" rx="6.5" fill={c.panel} stroke={ink} strokeOpacity="0.1" />
      </svg>
      {(on || own) && (
        <span className={cn("absolute bottom-1.5 right-1.5 grid h-5 w-5 place-items-center rounded-full", on ? "bg-[var(--accent)] text-white" : "bg-[var(--surface)] text-[var(--text-muted)] shadow")}>
          {on ? <Check className="h-3 w-3" strokeWidth={3} /> : <Pipette className="h-3 w-3" />}
        </span>
      )}
    </span>
  );
}

/** One colour to pick. While it is dragged about, it is passed on a few times a second. */
function Paint({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [now, setNow] = useState(value);
  const later = useRef(0);
  const say = useRef(onChange);
  useEffect(() => {
    say.current = onChange;
  });
  useEffect(() => {
    if (!later.current) setNow(value);
  }, [value]);
  useEffect(() => () => window.clearTimeout(later.current), []);
  const change = (v: string) => {
    setNow(v);
    window.clearTimeout(later.current);
    later.current = window.setTimeout(() => {
      later.current = 0;
      say.current(v);
    }, 90);
  };
  return (
    <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--border)] px-2.5 py-2 text-sm transition focus-within:border-[var(--highlight)] hover:bg-[var(--hover)]">
      <span className="relative h-7 w-7 shrink-0 rounded-full shadow-[inset_0_0_0_1px_rgba(128,128,128,0.35)]" style={{ background: now }}>
        <input type="color" aria-label={label} value={now} onChange={(e) => change(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
      </span>
      <span className="min-w-0">
        <span className="block truncate">{label}</span>
        <span className="block font-mono text-xs uppercase text-[var(--text-muted)]">{now}</span>
      </span>
    </label>
  );
}
