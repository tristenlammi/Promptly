import { Check, Monitor, Moon, Pipette, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { chooseColour } from "@/components/frame/AppColour";
import { useDockNames } from "@/components/frame/Dock";
import { shortName } from "@/components/frame/dockParts";
import { Button } from "@/components/shared/Button";
import { Mark } from "@/components/shared/Mark";
import { APP_COLOURS, ownColours } from "@/items/appColours";
import { useAllApps, useNavApps } from "@/items/navApps";
import { useThemeStore, type Theme } from "@/store/themeStore";
import { chooseTheme } from "@/theme/choose";
import { ownFrom, THEMES, threeOf, type Colours, type Mode, type Own } from "@/theme/palette";
import { cn } from "@/utils/cn";

import { Choice, Go, Row, Rows, Switch } from "./parts";
import { usePrefs } from "./save";

/** One look melts into the next. */
function pick(to: Parameters<typeof chooseTheme>[0]) {
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
  const d = document as Document & { startViewTransition?: (f: () => void) => unknown };
  if (still || !d.startViewTransition) chooseTheme(to);
  else d.startViewTransition(() => chooseTheme(to));
}

const word = (icon: typeof Sun, text: string) => {
  const Icon = icon;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Icon className="h-4 w-4" aria-hidden /> {text}
    </span>
  );
};

/** Colours and the dock. The same on every device. */
export function Look() {
  const theme = useThemeStore((s) => s.theme);
  const colours = useThemeStore((s) => s.colours);
  const mode: Mode = useThemeStore((s) => s.resolved());
  const names = useDockNames();
  const { iconStyle, setIconStyle } = useNavApps();
  const own = ownFrom(colours);
  const all = [...THEMES.map((t) => ({ id: t.id as string, label: t.label })), { id: "own", label: "Your own" }];
  // Picked once, one's own are kept while another theme is tried.
  const choose = (id: string) => pick({ colours: id === "own" ? { name: "own", own: colours.own ?? own } : { name: id, ...(colours.own ? { own: colours.own } : {}) } });
  const paint = (part: "accent" | "back" | "panel", to: string) => {
    const next: Own = part === "accent" ? { ...own, accent: to } : { ...own, [mode]: { ...own[mode], [part]: to } };
    chooseTheme({ colours: { name: "own", own: next } });
  };
  return (
    <>
      <Rows>
        <Choice<Theme>
          at="light-dark"
          title="Light or dark"
          value={theme}
          onChange={(m) => pick({ mode: m })}
          options={[
            { value: "system", label: word(Monitor, "Automatic"), name: "Automatic" },
            { value: "light", label: word(Sun, "Light"), name: "Light" },
            { value: "dark", label: word(Moon, "Dark"), name: "Dark" },
          ]}
        />
      </Rows>
      <Rows title="Colours">
        <div id="set-theme" className="p-3">
          <div role="radiogroup" aria-label="Colours" className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {all.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={colours.name === id}
                onClick={() => choose(id)}
                className={cn("group flex flex-col gap-1.5 rounded-[var(--r-btn)] text-left text-[length:var(--t-body)]", colours.name === id ? "font-medium text-[var(--text)]" : "text-[var(--text-muted)] hover:text-[var(--text)]")}
              >
                <Picture colours={id === "own" ? { name: "own", own: colours.own ?? own } : { name: id }} mode={mode} on={colours.name === id} own={id === "own"} />
                <span className="px-0.5">{label}</span>
              </button>
            ))}
          </div>
        </div>
        {colours.name === "own" && (
          <Row at="own-colours" title="Your own colours" detail={`The background and the panels are for ${mode === "dark" ? "dark" : "light"}; ${mode === "dark" ? "light" : "dark"} has its own.`} under>
            <span className="motion-fade-in grid w-full gap-2 sm:grid-cols-3">
              <Paint label="Buttons" value={own.accent} onChange={(v) => paint("accent", v)} />
              <Paint label="Background" value={own[mode].back} onChange={(v) => paint("back", v)} />
              <Paint label="Panels" value={own[mode].panel} onChange={(v) => paint("panel", v)} />
            </span>
          </Row>
        )}
      </Rows>
      <Rows title="The dock">
        <Go at="dock-apps" to="/apps" title="Which apps are in it" detail="Drag one in the dock to move it" />
        <Switch at="dock-names" title="Names under the icons" checked={names.names} onChange={names.choose} />
        <Choice
          at="dock-icons"
          title="Icons"
          value={iconStyle}
          onChange={(v) => void setIconStyle(v)}
          options={[
            { value: "color", label: "Colour" },
            { value: "line", label: "Plain" },
          ]}
        />
      </Rows>
      <AppColours />
    </>
  );
}

/** Every app in its colour. Press one to give it another. */
function AppColours() {
  const { all } = useAllApps();
  const { settings, save, busy } = usePrefs();
  const own = ownColours(settings.app_colours);
  const mine = Object.keys(own);
  return (
    <Rows title="The apps' colours" hint="What belongs together has one colour. Press an app to give it a colour of your own.">
      <div id="set-app-colours" className="p-3">
        <ul className="grid grid-cols-4 gap-1 sm:grid-cols-6">
          {all.map((app) => (
            <li key={app.id}>
              <button
                type="button"
                onClick={() => chooseColour(app)}
                aria-label={`${app.name}, change its colour`}
                className="flex w-full flex-col items-center gap-1.5 rounded-xl px-1 py-2.5 text-xs outline-none transition hover:bg-[var(--hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
              >
                <Mark icon={app.glyph} colour={APP_COLOURS[app.id]} size={36} />
                <span className="max-w-full truncate">{shortName(app)}</span>
              </button>
            </li>
          ))}
        </ul>
        {mine.length > 0 && (
          <Button size="sm" variant="ghost" className="mt-1.5" disabled={busy} onClick={() => void save({ app_colours: Object.fromEntries(mine.map((id) => [id, null])) }, { app_colours: {} })}>
            All back to the usual
          </Button>
        )}
      </div>
    </Rows>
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
    <label className="flex cursor-pointer items-center gap-2.5 rounded-[var(--r-btn)] bg-[var(--well)] px-2.5 py-2 text-[length:var(--t-body)] transition focus-within:outline focus-within:outline-2 focus-within:outline-[var(--highlight)] hover:bg-[var(--hover)]">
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
