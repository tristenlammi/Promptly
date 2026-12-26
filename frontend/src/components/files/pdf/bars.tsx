import { useRef, useState, type ComponentType, type ReactNode } from "react";
import {
  AlignCenter, AlignLeft, AlignRight, Bold, Check, ChevronDown, Circle, Copy, Droplet, Italic, Minus, Plus, Trash2,
} from "lucide-react";

import { Popover } from "@/components/shared/Popover";
import { Tooltip } from "@/components/shared/Tooltip";
import { cn } from "@/utils/cn";

import type { Align, FontKind, Mark } from "./model";

type Icon = ComponentType<{ className?: string }>;

/** A button of the bars. Pressing it leaves the typing where it is. */
export function BarButton({ label, icon: I, on, danger, disabled, shortcut, onClick, children, className, side = "bottom", more }: {
  label: string;
  icon?: Icon;
  on?: boolean;
  danger?: boolean;
  disabled?: boolean;
  shortcut?: string;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  children?: ReactNode;
  className?: string;
  side?: "top" | "bottom";
  /** It opens something. */
  more?: boolean;
}) {
  return (
    <Tooltip label={label} shortcut={shortcut} side={side}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={on === undefined || more ? undefined : on}
        aria-haspopup={more ? "menu" : undefined}
        aria-expanded={more ? on : undefined}
        disabled={disabled}
        onClick={onClick}
        className={cn("pdf-button", on && "is-on", danger && "is-danger", className)}
      >
        {I && <I className="h-[18px] w-[18px]" />}
        {children}
        {more && <ChevronDown className="-ml-0.5 h-3 w-3 opacity-60" />}
      </button>
    </Tooltip>
  );
}

export const Divide = () => <span className="pdf-divide" aria-hidden />;

export const COLORS = ["#1a1a19", "#d0342c", "#e07b1a", "#ffd933", "#2e9e55", "#1f74d6", "#7a4fd0", "#ffffff"];
const NAMES: Record<string, string> = {
  "#1a1a19": "Black", "#d0342c": "Red", "#e07b1a": "Orange", "#ffd933": "Yellow", "#2e9e55": "Green", "#1f74d6": "Blue", "#7a4fd0": "Purple", "#ffffff": "White",
};

function Colour({ value, label, none, onChange }: { value: string | null | undefined; label: string; none?: boolean; onChange: (c: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Tooltip label={label}>
        <button ref={btn} type="button" aria-label={label} aria-haspopup="dialog" aria-expanded={open} className="pdf-button" onClick={() => setOpen((o) => !o)}>
          <span className={cn("pdf-swatch", !value && "is-none")} style={{ background: value ?? undefined }} />
        </button>
      </Tooltip>
      <Popover open={open} onClose={() => setOpen(false)} anchor={btn.current} aria-label={label} className="p-2" focusOnOpen="none">
        <div data-pdf-bar="" className="grid grid-cols-5 gap-1">
          {none && (
            <button type="button" aria-label="None" title="None" className="pdf-pick" onClick={() => { onChange(null); setOpen(false); }}>
              <span className="pdf-swatch is-none" />
            </button>
          )}
          {COLORS.map((c) => (
            <button key={c} type="button" aria-label={NAMES[c]} title={NAMES[c]} className="pdf-pick" onClick={() => { onChange(c); setOpen(false); }}>
              <span className="pdf-swatch" style={{ background: c }}>
                {value === c && <Check className={cn("h-3.5 w-3.5", c === "#ffffff" || c === "#ffd933" ? "text-black" : "text-white")} />}
              </span>
            </button>
          ))}
          <label className="pdf-pick cursor-pointer" title="Another colour">
            <span className="pdf-swatch is-any" />
            <input type="color" aria-label="Another colour" className="sr-only" value={value ?? "#000000"} onChange={(e) => onChange(e.target.value)} />
          </label>
        </div>
      </Popover>
    </>
  );
}

function Stepper({ label, value, min, max, step, onChange }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const set = (v: number) => onChange(Math.min(max, Math.max(min, Math.round(v * 10) / 10)));
  return (
    <span className="pdf-stepper" role="group" aria-label={label}>
      <button type="button" aria-label="Smaller" onClick={() => set(value - step)}><Minus className="h-3.5 w-3.5" /></button>
      <input
        aria-label={label}
        inputMode="decimal"
        value={draft ?? String(Math.round(value * 10) / 10)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          const v = Number((draft ?? "").replace(",", "."));
          if (draft !== null && v > 0) set(v);
          setDraft(null);
        }}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
      <button type="button" aria-label="Larger" onClick={() => set(value + step)}><Plus className="h-3.5 w-3.5" /></button>
    </span>
  );
}

function Widths({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <span className="flex" role="group" aria-label="Thickness">
      {([[1.5, "Thin", 1.5], [3, "Medium", 3], [6, "Thick", 5.5]] as const).map(([w, name, dot]) => (
        <button key={w} type="button" aria-label={name} title={name} aria-pressed={value === w} className={cn("pdf-button", value === w && "is-on")} onClick={() => onChange(w)}>
          <span className="block w-4 rounded-full bg-current" style={{ height: dot }} />
        </button>
      ))}
    </span>
  );
}

const FONT_NAMES: Record<FontKind, string> = { sans: "Sans", serif: "Serif", mono: "Typewriter" };

export interface Look {
  color?: string | null;
  fill?: string | null;
  width?: number;
  opacity?: number;
  size?: number;
  font?: FontKind;
  bold?: boolean;
  italic?: boolean;
  align?: Align;
}
export type LookPart = "color" | "fill" | "width" | "opacity" | "letters" | "size";

/** Which of these a kind of mark has. */
export const partsOf = (type: Mark["type"] | "words"): LookPart[] =>
  type === "words" ? ["letters", "color"]
  : type === "text" ? ["letters", "color", "fill"]
  : type === "ink" || type === "line" || type === "arrow" ? ["color", "width", "opacity"]
  : type === "rect" || type === "ellipse" ? ["color", "fill", "width", "opacity"]
  : type === "tick" || type === "cross" || type === "dot" ? ["color", "size"]
  : type === "highlight" || type === "underline" || type === "strike" || type === "note" ? ["color"]
  : type === "picture" ? ["opacity"]
  : [];

export function LookBar({ parts, look, onChange }: { parts: LookPart[]; look: Look; onChange: (change: Look) => void }) {
  const has = (p: LookPart) => parts.includes(p);
  return (
    <>
      {has("letters") && (
        <>
          <select aria-label="Font" className="pdf-select" value={look.font ?? "sans"} onChange={(e) => onChange({ font: e.target.value as FontKind })}>
            {(Object.keys(FONT_NAMES) as FontKind[]).map((f) => <option key={f} value={f}>{FONT_NAMES[f]}</option>)}
          </select>
          <Stepper label="Size" value={look.size ?? 14} min={4} max={200} step={1} onChange={(size) => onChange({ size })} />
          <BarButton label="Bold" icon={Bold} on={!!look.bold} onClick={() => onChange({ bold: !look.bold })} />
          <BarButton label="Italic" icon={Italic} on={!!look.italic} onClick={() => onChange({ italic: !look.italic })} />
          <BarButton
            label={`Aligned ${look.align === "center" ? "in the middle" : look.align === "right" ? "right" : "left"}`}
            icon={look.align === "center" ? AlignCenter : look.align === "right" ? AlignRight : AlignLeft}
            onClick={() => onChange({ align: look.align === "center" ? "right" : look.align === "right" ? "left" : "center" })}
          />
          <Divide />
        </>
      )}
      {has("size") && <Stepper label="Size" value={look.size ?? 18} min={6} max={200} step={2} onChange={(size) => onChange({ size })} />}
      {has("color") && <Colour label="Colour" value={look.color} onChange={(c) => onChange({ color: c ?? "#000000" })} />}
      {has("fill") && <Colour label="Fill" none value={look.fill} onChange={(fill) => onChange({ fill })} />}
      {has("width") && <Widths value={look.width ?? 1.5} onChange={(width) => onChange({ width })} />}
      {has("opacity") && (
        <BarButton label={(look.opacity ?? 1) < 1 ? "See-through" : "Solid"} icon={(look.opacity ?? 1) < 1 ? Droplet : Circle} on={(look.opacity ?? 1) < 1} onClick={() => onChange({ opacity: (look.opacity ?? 1) < 1 ? 1 : 0.4 })} />
      )}
    </>
  );
}

export function EndButtons({ onCopy, onDelete, what }: { onCopy?: () => void; onDelete: () => void; what: string }) {
  return (
    <>
      {onCopy && <BarButton label="Duplicate" icon={Copy} onClick={onCopy} />}
      <BarButton label={`Delete ${what}`} icon={Trash2} danger shortcut="Del" onClick={onDelete} />
    </>
  );
}
