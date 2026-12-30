import { Check, Palette, Pipette } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Mark } from "@/components/shared/Mark";
import type { MenuItem } from "@/components/shared/Menu";
import { APP_COLOURS, ownColours, PICKS, USUAL } from "@/items/appColours";
import type { NavApp } from "@/items/builtInApps";
import { usePrefs } from "@/settings/save";

type App = Pick<NavApp, "id" | "name" | "glyph">;

const useOpen = create<{ app: App | null; open: (app: App | null) => void }>((set) => ({ app: null, open: (app) => set({ app }) }));

/** Opens the colours for one app, from anywhere in the main app. */
export const chooseColour = (app: App) => useOpen.getState().open(app);

/** The row for an app's right-click menu. */
export const colourItem = (app: App): MenuItem => USUAL[app.id] !== undefined && { label: "Colour", icon: Palette, onSelect: () => chooseColour(app) };

/** The colour of one app: a few to pick from, any other, or the usual one. The same on every device. */
export function AppColourDialog() {
  const app = useOpen((s) => s.app);
  const close = () => useOpen.getState().open(null);
  return (
    <Dialog open={!!app} onClose={close} title={app ? (app.name.endsWith("s") ? `${app.name}\u2019 colour` : `${app.name}\u2019s colour`) : ""} size="sm">
      {app && <Colours key={app.id} app={app} />}
    </Dialog>
  );
}

function Colours({ app }: { app: App }) {
  const { settings, save } = usePrefs();
  const all = ownColours(settings.app_colours);
  const own = all[app.id];
  const now = (own ?? USUAL[app.id]).toLowerCase();
  const choose = (picked: string | null) => {
    const hex = picked?.toLowerCase() ?? null;
    const rest = { ...all };
    delete rest[app.id];
    void save({ app_colours: { [app.id]: hex } }, { app_colours: hex ? { ...rest, [app.id]: hex } : rest });
  };
  return (
    <div className="flex flex-col gap-5 pb-1">
      <div className="flex items-center gap-3.5">
        <Mark icon={app.glyph} colour={APP_COLOURS[app.id]} size={56} />
        <p className="ui-small" aria-live="polite">
          {own ? "Your own colour, on all your devices." : "The usual colour."}
        </p>
      </div>
      <div role="radiogroup" aria-label="Colours" className="grid grid-cols-7 gap-1.5">
        {PICKS.map(([name, hex], i) => {
          const on = hex.toLowerCase() === now;
          return (
            <button
              key={hex}
              type="button"
              role="radio"
              aria-checked={on}
              data-autofocus={on || (i === 0 && !PICKS.some(([, h]) => h.toLowerCase() === now)) || undefined}
              aria-label={name}
              title={name}
              onClick={() => choose(hex)}
              className="grid h-11 place-items-center rounded-xl outline-none transition hover:bg-[var(--hover)] focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            >
              <span className="grid h-[34px] w-[34px] place-items-center rounded-[11px] text-white" style={{ background: hex }}>
                {on && <Check className="h-4 w-4" strokeWidth={3} aria-hidden />}
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex items-center justify-between gap-3">
        <AnyColour value={now} onChange={choose} />
        <Button variant="ghost" disabled={!own} onClick={() => choose(null)}>
          Back to the usual
        </Button>
      </div>
    </div>
  );
}

/** The browser's own picker. It says each colour it is dragged over: only where it stays is saved. */
function AnyColour({ value, onChange }: { value: string; onChange: (hex: string) => void }) {
  const [now, setNow] = useState(value);
  const later = useRef(0);
  useEffect(() => {
    if (!later.current) setNow(value);
  }, [value]);
  useEffect(() => () => window.clearTimeout(later.current), []);
  return (
    <label className="relative flex h-10 cursor-pointer items-center gap-2 rounded-[var(--r-btn)] bg-[var(--well)] px-3 text-[length:var(--t-body)] transition focus-within:outline focus-within:outline-2 focus-within:outline-[var(--highlight)] hover:bg-[var(--hover)]">
      <Pipette className="h-4 w-4 text-[var(--text-muted)]" aria-hidden />
      Any colour
      <input
        type="color"
        aria-label="Any colour"
        value={now}
        onChange={(e) => {
          const hex = e.target.value;
          setNow(hex);
          window.clearTimeout(later.current);
          later.current = window.setTimeout(() => {
            later.current = 0;
            onChange(hex);
          }, 200);
        }}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
    </label>
  );
}
