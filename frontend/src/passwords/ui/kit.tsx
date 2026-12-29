// Small building blocks for the vault's screens. They're Promptly's shared parts
// (components/shared) with the vault's own habits: a secret is dots until asked for and is only
// in the page while it shows. Nothing here reaches the main app's stores.
import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { type ButtonHTMLAttributes, createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Button as SharedButton } from "../../components/shared/Button";
import { Dialog } from "../../components/shared/Dialog";
import { Field } from "../../components/shared/Field";
import { Tooltip } from "../../components/shared/Tooltip";
import { buf } from "../core/bytes";
import type { Look } from "../core/look";
import type { Item, ItemBody } from "../core/model";
import type { Uses } from "../core/uses";
import type { VaultClient } from "../core/vault";
import { useBackLayer } from "./backstack";
import type { Platform } from "./platform";
import type { People } from "./people";
import type { CheckState } from "./useCheckUp";

export type Settings = {
  /** 0: never by itself. */
  autoLockMinutes: number;
  clipboardSeconds: number;
  lockOnSleep: boolean;
  healthOptIn: boolean;
  fillOnClickOnly: boolean;
  /** Ask, five characters of a hash at a time, whether passwords are in known leaks. */
  checkLeaks: boolean;
};
export const DEFAULT_SETTINGS: Settings = { autoLockMinutes: 15, clipboardSeconds: 30, lockOnSleep: true, healthOptIn: false, fillOnClickOnly: false, checkLeaks: true };

/** The one button in the bar at the bottom. */
export type Offer = { label: ReactNode; run: () => void };

export type Ctx = {
  platform: Platform;
  vault: VaultClient;
  settings: Settings;
  setSettings: (s: Settings) => void;
  preview: boolean;
  version: number;
  bump: () => void;
  go: (route: string) => void;
  /** Up to the page this one belongs to. */
  up: (parent: string) => void;
  route: string;
  toast: (message: string, kind?: "ok" | "err", offer?: Offer) => void;
  copy: (text: string, what: string, sensitive?: boolean, offer?: Offer) => Promise<boolean>;
  /** Copy one line of an entry, and offer the one wanted after it. */
  copyLine: (item: Item, lineId?: string) => Promise<void>;
  /** Lock now, as the Lock button does. */
  lock: () => Promise<void>;
  /** Wide enough for the list and what's opened beside each other. */
  wide: boolean;
  look: Look;
  setLook: (l: Partial<Look>) => Promise<void>;
  uses: Uses;
  /** Vaults whose entries show their sites' own icons. */
  icons: Set<string>;
  people: People;
  check: CheckState;
  /** An entry that wants the vault password first. Resolves to false when they didn't give it. */
  confirmIt: (item: Item) => Promise<boolean>;
  open: (sheet: Sheet) => void;
  /** Something half typed, so a lock (or a slip) doesn't lose it. */
  draft: { current: Draft | null };
};

export type Draft = { id?: string; vaultId: string; body: ItemBody };

/** What can lie over the page, from anywhere in the vault. */
export type Sheet =
  | { t: "add"; title?: string; kind?: string; vaultId?: string; folderId?: string; draft?: Draft; note?: string }
  | { t: "edit"; id: string; draft?: Draft }
  | { t: "share"; id: string }
  | { t: "fix"; id: string }
  | { t: "once"; id: string }
  | { t: "folder" };

export const VaultContext = createContext<Ctx | null>(null);

export function useVault(): Ctx {
  const c = useContext(VaultContext);
  if (!c) throw new Error("no vault context");
  return c;
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: "primary" | "plain" | "danger" | "ghost"; small?: boolean; busy?: boolean; block?: boolean };

export function Button({ kind = "plain", small, busy, className = "", ...rest }: BtnProps) {
  const variant = kind === "primary" ? "primary" : kind === "ghost" ? "ghost" : "secondary";
  return <SharedButton type="button" {...rest} variant={variant} size={small ? "sm" : "md"} loading={busy} className={kind === "danger" ? `!text-[var(--danger-ink)] ${className}` : className} />;
}

export function IconButton({ label, onClick, children, disabled, pressed }: { label: string; onClick: () => void; children: ReactNode; disabled?: boolean; pressed?: boolean }) {
  return (
    <Tooltip label={label}>
      <button type="button" aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick} className="ui-ib ui-reach">
        {children}
      </button>
    </Tooltip>
  );
}

export const inputClass = "ui-field";

export function Label({ text, children, hint }: { text: string; children: ReactNode; hint?: string }) {
  return (
    <Field label={text} hint={hint}>
      {children}
    </Field>
  );
}

export function Callout({ kind = "info", children }: { kind?: "info" | "warn" | "danger"; children: ReactNode }) {
  return (
    <div className="pw-note" data-kind={kind} role={kind === "danger" ? "alert" : undefined}>
      {children}
    </div>
  );
}

let modals = 0;
const watching = new Set<() => void>();
const counted = (by: number) => {
  modals += by;
  watching.forEach((f) => f());
};
/** Whether something lies over the page now, so what floats knows to keep out of its way. */
export const useModals = (): boolean =>
  useSyncExternalStore(
    (f) => {
      watching.add(f);
      return () => watching.delete(f);
    },
    () => modals > 0,
  );

/** One task over the page: in the middle on a computer, from the bottom on a phone, where Back
 *  closes it too. */
export function Modal({ title, description, onClose, children, wide, small, foot, onBack, bar, routed }: { title: string; description?: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean; small?: boolean; foot?: ReactNode; onBack?: () => boolean | void; /** In place of the title, which stays its name. */ bar?: ReactNode; /** It has an address of its own, so Back leaves it by itself. */ routed?: boolean }) {
  useBackLayer(!routed, onBack ?? onClose);
  useEffect(() => {
    counted(1);
    return () => counted(-1);
  }, []);
  return (
    <Dialog open onClose={onClose} title={bar ?? title} label={bar ? title : undefined} description={description} footer={foot} size={wide ? "lg" : small ? "sm" : "md"} widthClass={wide || small ? undefined : "max-w-[460px]"}>
      <div className="text-[var(--text)]">{children}</div>
    </Dialog>
  );
}

/** Dots, and never how many characters there really are. */
export const DOTS = "••••••••••";

/** Showing a secret. Press and hold the eye: it shows while held. A short press (or the keyboard)
 *  leaves it showing until pressed again. It goes back to dots when the page is put away. */
export function useReveal() {
  const [shown, setShown] = useState(false);
  const press = useRef<{ at: number; was: boolean } | null>(null);
  const hide = useCallback(() => setShown(false), []);
  useEffect(() => {
    if (!shown) return;
    const away = () => document.visibilityState === "hidden" && hide();
    document.addEventListener("visibilitychange", away);
    return () => document.removeEventListener("visibilitychange", away);
  }, [shown, hide]);
  const eye = {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button) return;
      press.current = { at: Date.now(), was: shown };
      setShown(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* a made-up pointer in a test */
      }
    },
    onPointerUp: () => {
      const p = press.current;
      if (p && Date.now() - p.at > 400) setShown(false);
    },
    onPointerCancel: () => {
      press.current = null;
      setShown(false);
    },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    onClick: () => {
      const p = press.current;
      press.current = null;
      if (!p) setShown((s) => !s); // The keyboard, or a screen reader.
      else if (Date.now() - p.at <= 400) setShown(!p.was);
    },
  };
  return { shown, hide, eye };
}

export function Eyelet({ label, reveal }: { label: string; reveal: ReturnType<typeof useReveal> }) {
  return (
    <button type="button" className="ui-ib ui-reach pw-eye" aria-label={reveal.shown ? `Hide ${label}` : `Show ${label}`} aria-pressed={reveal.shown} title={reveal.shown ? undefined : "Hold to look, press to keep it showing"} {...reveal.eye}>
      {reveal.shown ? <EyeOff className="h-[18px] w-[18px]" /> : <Eye className="h-[18px] w-[18px]" />}
    </button>
  );
}

/** A secret with its digits and signs in colours of their own, so an l and a 1 can be told apart. */
export function SecretText({ text, plain }: { text: string; plain?: boolean }) {
  return (
    <span className="pw-secret" data-testid="revealed">
      {[...text].map((c, i) => (
        <span key={i} data-c={/\d/.test(c) ? "digit" : /\p{L}/u.test(c) ? undefined : "sign"} style={plain ? undefined : { animationDelay: `${Math.min(i, 40) * 11}ms` }}>
          {c}
        </span>
      ))}
    </span>
  );
}

/** A secret shown as dots until asked for, with copy. Only in the page while it shows. */
export function SecretRow({ label, value, what }: { label: string; value: string; what?: string; mono?: boolean }) {
  const reveal = useReveal();
  const { copy } = useVault();
  return (
    <div className="pw-line">
      <div className="pw-line-words">
        <span className="pw-line-label">{label}</span>
        <span className="pw-line-value">{reveal.shown ? <SecretText text={value} /> : <span className="pw-dots">{DOTS}</span>}</span>
      </div>
      <Eyelet label={label} reveal={reveal} />
      <CopyButton label={label} value={value} onCopy={() => copy(value, what ?? label, true)} />
    </div>
  );
}

export function CopyButton({ label, onCopy }: { label: string; value?: string; onCopy: () => Promise<unknown> | void }) {
  const [done, setDone] = useState(false);
  return (
    <IconButton
      label={`Copy ${label}`}
      onClick={async () => {
        if ((await onCopy()) === false) return;
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done ? <Check className="pw-done h-[18px] w-[18px]" /> : <Copy className="h-[18px] w-[18px]" />}
    </IconButton>
  );
}

export function PlainRow({ label, value, copyable = true }: { label: string; value: string; copyable?: boolean }) {
  const { copy } = useVault();
  return (
    <div className="pw-line">
      <div className="pw-line-words">
        <span className="pw-line-label">{label}</span>
        <span className="pw-line-value whitespace-pre-wrap">{value}</span>
      </div>
      {copyable && <CopyButton label={label} onCopy={() => copy(value, label)} />}
    </div>
  );
}

/** Only ever web links: no javascript: or data: from an imported item. */
export function safeHref(url: string): string | undefined {
  try {
    const u = new URL(url.includes("://") ? url : `https://${url}`);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : undefined;
  } catch {
    return undefined;
  }
}

export function downloadBlob(data: Uint8Array | string, name: string, type: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([typeof data === "string" ? data : buf(data)], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return "Something went wrong";
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div role="status" className="pw-wait">
      <span className="ui-spin" />
      {label}
    </div>
  );
}
