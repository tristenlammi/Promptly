// What both layouts are made of: tiles, faces, the ring that runs out, a line that copies itself.
import { AtSign, Check, Copy, CreditCard, FileKey2, IdCard, KeyRound, Landmark, StickyNote, Terminal, Timer, User, Wifi } from "lucide-react";
import { type ComponentType, useEffect, useState, useSyncExternalStore } from "react";

import { UserAvatar } from "../../components/shared/UserAvatar";
import { hostOf } from "../core/match";
import type { Item, ItemBody } from "../core/model";
import { hueOf, inFours, letterOf, type Line } from "../core/show";
import { periodOf, secondsLeft, totpCode } from "../core/totp";
import { DOTS, Eyelet, SecretText, useReveal, useVault } from "./kit";

// ---- One clock for everything that runs down -------------------------------------------

const hearing = new Set<() => void>();
let beat: ReturnType<typeof setInterval> | null = null;
let now = Date.now();
function subscribe(f: () => void) {
  hearing.add(f);
  now = Date.now();
  beat ??= setInterval(() => {
    now = Date.now();
    hearing.forEach((g) => g());
  }, 500);
  return () => {
    hearing.delete(f);
    if (!hearing.size && beat) {
      clearInterval(beat);
      beat = null;
    }
  };
}
export const useSecond = (): number => useSyncExternalStore(subscribe, () => Math.floor(now / 1000));

const AROUND = 2 * Math.PI * 8;
/** How much is left, 0 to 1. */
export function Ring({ left, label }: { left: number; label?: string }) {
  return (
    <svg className="pw-ring" viewBox="0 0 22 22" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <circle cx="11" cy="11" r="8" />
      <circle cx="11" cy="11" r="8" strokeDasharray={AROUND} strokeDashoffset={AROUND * (1 - Math.max(0, Math.min(1, left)))} />
    </svg>
  );
}

export function useCode(cfg: ItemBody["totp"]): { code: string; left: number; seconds: number; error: string } {
  const second = useSecond();
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const step = cfg ? Math.floor(second / periodOf(cfg)) : 0;
  useEffect(() => {
    if (!cfg?.secret) return;
    let live = true;
    totpCode(cfg, step * periodOf(cfg) * 1000)
      .then((c) => live && (setCode(c), setError("")))
      .catch(() => live && setError("This code's setup key doesn't work"));
    return () => {
      live = false;
    };
  }, [cfg, step]);
  const seconds = cfg ? secondsLeft(cfg, second * 1000) : 0;
  return { code, seconds, left: cfg ? seconds / periodOf(cfg) : 0, error };
}

export const spaced = (code: string): string => (code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : code);

// ---- Tiles and faces -------------------------------------------------------------------

const GLYPH: Record<string, ComponentType<{ className?: string }>> = { note: StickyNote, card: CreditCard, document: IdCard, identity: User, wifi: Wifi, bank: Landmark, apikey: KeyRound, ssh: Terminal, totp: Timer, passkey: KeyRound, alias: AtSign };

/** Only for entries that asked. Goes through your server, so the site sees the server and not
 *  you; the server sees the domain at that moment and keeps nothing. */
const icons = new Map<string, string | null>();
function useSiteIcon(host: string | null): string | null {
  const { platform } = useVault();
  const [, drawn] = useState(0);
  useEffect(() => {
    if (!host || icons.has(host)) return;
    let live = true;
    icons.set(host, null);
    platform.api
      .icon(host)
      .then((raw: ArrayBuffer) => {
        icons.set(host, URL.createObjectURL(new Blob([raw])));
        if (live) drawn((n) => n + 1);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [host, platform]);
  return host ? icons.get(host) ?? null : null;
}

export function Tile({ item, size = 40 }: { item: Item; size?: 34 | 40 | 56 | 68 | 76 }) {
  const { icons: on } = useVault();
  const b = item.body;
  const url = b.urls?.find((u) => u.url)?.url;
  const src = useSiteIcon(url && (b.icon || on.has(item.vaultId)) ? hostOf(url) : null);
  const Glyph = b.kind === "login" ? null : GLYPH[b.kind] ?? FileKey2;
  return (
    <span className="pw-tile" data-hue={hueOf(b.title)} data-size={size} aria-hidden>
      {src ? <img src={src} alt="" /> : Glyph ? <Glyph /> : letterOf(b.title)}
    </span>
  );
}

export function Face({ id, name, size = 30 }: { id: string; name: string; size?: number }) {
  return <UserAvatar name={name} userId={id} size={size} />;
}

export function Faces({ people, size = 28 }: { people: { id: string; name: string }[]; size?: number }) {
  return (
    <span className="ui-people" aria-hidden>
      {people.slice(0, 3).map((p) => (
        <span key={p.id} className="rounded-full"><Face id={p.id} name={p.name} size={size} /></span>
      ))}
    </span>
  );
}

// ---- A line that copies itself ---------------------------------------------------------

const cardNumbers = new Set(["cardNumber"]);

/** Tap it and it's copied. The eye shows it. */
export function CopyLine({ item, line, low }: { item: Item; line: Line; low?: boolean }) {
  const { copyLine } = useVault();
  const reveal = useReveal();
  const [hit, setHit] = useState(0);
  const shownValue = cardNumbers.has(line.id) ? inFours(line.value) : line.id === "expires" && /^\d{4}-\d\d-\d\d$/.test(line.value) ? new Date(`${line.value}T12:00`).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) : line.value;
  const name = line.label.toLowerCase();
  const go = async () => {
    await copyLine(item, line.id);
    setHit((n) => n + 1);
  };
  useEffect(() => {
    if (!hit) return;
    const t = setTimeout(() => setHit(0), 1000);
    return () => clearTimeout(t);
  }, [hit]);
  return (
    <div className="pw-line" data-hit={hit || undefined} data-low={low || undefined} data-field={line.id}>
      {!line.still && <button type="button" className="pw-hit" aria-label={`Copy ${name}`} onClick={() => void go()} />}
      <div className="pw-line-words">
        <span className="pw-line-label">{line.label}</span>
        {line.as === "code" ? (
          <LiveCode item={item} />
        ) : line.secret && !reveal.shown ? (
          <span className="pw-line-value pw-dots">{DOTS}</span>
        ) : line.secret ? (
          <span className="pw-line-value"><SecretText text={shownValue} plain={line.as === "long"} /></span>
        ) : (
          <span className="pw-line-value whitespace-pre-wrap" data-clip={line.as === "long" && line.id !== "notes" ? "" : undefined}>{shownValue}</span>
        )}
      </div>
      {line.as === "code" ? <CodeRing item={item} /> : line.secret && <Eyelet label={name} reveal={reveal} />}
      {!line.still && <span className="pw-copyic" aria-hidden>{hit ? <Check className="pw-done h-[18px] w-[18px]" /> : <Copy className="h-[18px] w-[18px]" />}</span>}
    </div>
  );
}

export function LiveCode({ item }: { item: Item }) {
  const { code, error } = useCode(item.body.totp);
  return error ? <span className="pw-line-value">{error}</span> : <span className="pw-code" data-testid="totp-code">{spaced(code) || "\u2007"}</span>;
}

export function CodeRing({ item }: { item: Item }) {
  const { left, seconds } = useCode(item.body.totp);
  return <span className="grid h-[34px] w-[34px] place-items-center text-[var(--text-muted)]"><Ring left={left} label={`${seconds} seconds left`} /></span>;
}

export function DrawnTick() {
  return (
    <svg className="pw-tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

/** What was typed, marked in what was found. */
export function Marked({ text, query }: { text: string; query: string }) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </>
  );
}

const DAY = 86_400_000;
/** "today", "12 May", "12 May 2024". */
export function dayText(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const t = d.getTime();
  if (Number.isNaN(t)) return "";
  const mid = new Date(now).setHours(0, 0, 0, 0);
  if (t >= mid && t < mid + DAY) return "today";
  if (t >= mid - DAY && t < mid) return "yesterday";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "long", ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });
}

/** The day and the minute: "3 Dec 2026, 14:05". For a list of old versions, where the day alone isn't enough. */
export const momentText = (iso: string): string => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Out of reach of the finger and the keyboard while something lies over it. React 18 doesn't know
 *  `inert`, so it goes on as the plain attribute it is. */
export const off = (yes: boolean) => (yes ? { inert: "" } : {}) as object;
