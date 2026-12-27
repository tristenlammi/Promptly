import { Check, Monitor, Moon, Pipette, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Shade, SideLook } from "@/app/looks";
import { useResolvedTheme } from "@/app/ThemeController";
import { SegmentedControl } from "@/components/ui";
import { cn } from "@/lib/cn";
import { ownFrom, THEMES, threeOf, type Colours, type Mode, type Own } from "@/lib/palette";
import { Row } from "./ui";

const SHADES = [
  { value: "app" as const, label: "Like the app" },
  { value: "system" as const, label: "System", icon: <Monitor /> },
  { value: "light" as const, label: "Light", icon: <Sun /> },
  { value: "dark" as const, label: "Dark", icon: <Moon /> },
];

/** The theme of one side of the app: a ready one, or the person's own colours. */
export function ThemePicker({ look, onChange }: { look: SideLook; onChange: (to: Partial<SideLook>) => void }) {
  // The settings wear what is chosen here, so what shows is what is being changed.
  const mode: Mode = useResolvedTheme();
  const { colours } = look;
  const own = ownFrom(colours);
  const all = [...THEMES.map((t) => ({ id: t.id, label: t.label })), { id: "own", label: "Your own" }];
  // Picked once, one's own are kept while another theme is tried.
  const choose = (id: string) => onChange({ colours: id === "own" ? { name: "own", own: colours.own ?? own } : { name: id, ...(colours.own ? { own: colours.own } : {}) } });
  const paint = (part: "accent" | "back" | "panel", to: string) => {
    const next: Own = part === "accent" ? { ...own, accent: to } : { ...own, [mode]: { ...own[mode], [part]: to } };
    onChange({ colours: { name: "own", own: next } });
  };
  return (
    <>
      <div role="radiogroup" aria-label="Theme" className="mt-4 grid grid-cols-3 gap-3">
        {all.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={colours.name === id}
            onClick={() => choose(id)}
            className="group flex flex-col gap-1.5 rounded-lg text-left text-sm text-fg-muted hover:text-fg focus-ring aria-checked:font-medium aria-checked:text-fg"
          >
            <Picture colours={id === "own" ? { name: "own", own: colours.own ?? own } : { name: id }} mode={mode} on={colours.name === id} own={id === "own"} />
            <span className="px-0.5">{label}</span>
          </button>
        ))}
      </div>
      {colours.name === "own" ? (
        <div className="mt-4 grid animate-[pp-fade-in_180ms_ease-out] grid-cols-3 gap-3 border-b border-border-subtle pb-4">
          <Paint label="Accent" value={own.accent} onChange={(v) => paint("accent", v)} />
          <Paint label="Background" value={own[mode].back} onChange={(v) => paint("back", v)} />
          <Paint label="Panels" value={own[mode].panel} onChange={(v) => paint("panel", v)} />
          <p className="col-span-3 text-xs text-fg-subtle">
            The background and the panels are for {mode === "dark" ? "dark" : "light"}. {mode === "dark" ? "Light" : "Dark"} has its own. A colour that would make words hard to read is moved a little.
          </p>
        </div>
      ) : null}
      <Row label="Light or dark">
        <SegmentedControl<Shade> aria-label="Light or dark" value={look.mode} onChange={(mode) => onChange({ mode })} segments={SHADES} />
      </Row>
    </>
  );
}

/** A window in a theme's colours. */
function Picture({ colours, mode, on, own }: { colours: Colours; mode: Mode; on: boolean; own: boolean }) {
  const c = threeOf(colours, mode);
  const ink = mode === "dark" ? "#ffffff" : "#000000";
  return (
    <span className={cn("relative block overflow-hidden rounded-lg border transition-[box-shadow,border-color] duration-200", on ? "border-accent shadow-[0_0_0_1px_var(--accent)]" : "border-border group-hover:border-border-strong")}>
      <svg viewBox="0 0 160 84" aria-hidden className="block w-full">
        <rect width="160" height="84" fill={c.back} />
        <rect width="46" height="84" fill={c.frame} />
        <rect x="46" width="114" height="17" fill={c.panel} />
        <rect x="54" y="5" width="74" height="7" rx="3.5" fill={c.back} />
        <rect x="6" y="6" width="14" height="6" rx="3" fill={c.accent} />
        {[0, 1, 2, 3].map((i) => (
          <rect key={i} x="6" y={22 + i * 11} width={[34, 26, 31, 22][i]} height="5" rx="2.5" fill={ink} opacity={i === 1 ? 0.42 : 0.17} />
        ))}
        <rect x="60" y="30" width="62" height="6" rx="3" fill={ink} opacity="0.5" />
        <rect x="60" y="42" width="84" height="4" rx="2" fill={ink} opacity="0.17" />
        <rect x="60" y="50" width="72" height="4" rx="2" fill={ink} opacity="0.17" />
        <rect x="60" y="62" width="32" height="11" rx="5.5" fill={c.accent} />
      </svg>
      {on || own ? (
        <span className={cn("absolute right-1.5 bottom-1.5 grid size-5 place-items-center rounded-full [&>svg]:size-3", on ? "bg-accent text-on-accent" : "bg-overlay text-fg-muted shadow-sm")}>{on ? <Check strokeWidth={3} /> : <Pipette />}</span>
      ) : null}
    </span>
  );
}

/** One colour to pick. While it is dragged about, it is passed on a few times a second. */
function Paint({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [now, setNow] = useState(value);
  const later = useRef<number>(0);
  const say = useRef(onChange);
  useEffect(() => void (say.current = onChange));
  useEffect(() => {
    if (!later.current) setNow(value);
  }, [value]);
  useEffect(() => () => window.clearTimeout(later.current), []);
  const pick = (v: string) => {
    setNow(v);
    window.clearTimeout(later.current);
    later.current = window.setTimeout(() => {
      later.current = 0;
      say.current(v);
    }, 90);
  };
  return (
    <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-surface px-2.5 py-2 text-sm hover:border-border-strong has-focus-visible:ring-2 has-focus-visible:ring-ring">
      <span className="relative size-7 shrink-0 rounded-full shadow-[inset_0_0_0_1px_rgb(128_128_128/0.35)]" style={{ background: now }}>
        <input type="color" aria-label={label} value={now} onChange={(e) => pick(e.target.value)} className="absolute inset-0 size-full cursor-pointer opacity-0" />
      </span>
      <span className="min-w-0">
        <span className="block truncate">{label}</span>
        <span className="block font-mono text-xs text-fg-subtle uppercase">{now}</span>
      </span>
    </label>
  );
}
