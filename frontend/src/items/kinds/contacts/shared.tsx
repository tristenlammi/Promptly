import { Mail, MessageSquare, Phone, Users, Sparkles, type LucideIcon } from "lucide-react";
import { useLayoutEffect, useMemo, useState, type CSSProperties, type RefObject } from "react";

import type { ItemHandle } from "@/items/useItem";
import { useAuthStore } from "@/store/authStore";
import { cn } from "@/utils/cn";

import { avatarColor, homeCountry, initials } from "./model";
import { useLinkedPerson } from "./photosLink";
import type { Contact, ContactsData, InteractionType } from "./types";
import "./contacts.css";

/* Contacts: small shared pieces. The face, the edit helper, the download helper. */

export type Handle = ItemHandle<ContactsData>;

/** Their photo, or with none of their own their face from Photos when
 *  they're linked to someone there (``linked={false}``: only their own,
 *  e.g. the edit form's photo picker), or ``also``; else a calm letter in a
 *  colour that stays the same for that person. */
export function ContactAvatar({ contact, size = 40, className, linked = true, also }: { contact: Contact; size?: number; className?: string; linked?: boolean; also?: string | null }) {
  const person = useLinkedPerson(contact.id);
  const src = contact.photo || (linked ? person?.face : null) || also || null;
  // A face link that's gone stale falls back to the initials.
  const [broken, setBroken] = useState<string | null>(null);
  const style = { width: size, height: size, "--who": avatarColor(contact) } as CSSProperties;
  if (src && src !== broken) {
    return <img src={src} alt="" aria-hidden width={size} height={size} loading="lazy" decoding="async" draggable={false} onError={() => setBroken(src)} className={cn("ct-av", className)} style={style} />;
  }
  return (
    <span aria-hidden className={cn("ct-av", className)} style={{ ...style, fontSize: Math.round(size * 0.35) }}>
      {initials(contact)}
    </span>
  );
}

/** Change one contact (stamps ``updated_at``). ``fn`` may run again on
 *  newer data: make ids / times before calling, and only set what changed. */
export function editContact(item: Handle, id: string, fn: (c: Contact, d: ContactsData) => void): void {
  const now = new Date().toISOString();
  item.update((d) => {
    const c = d.contacts.find((x) => x.id === id);
    if (!c) return;
    fn(c, d);
    c.updated_at = now;
  });
}

/** The country this person's national phone numbers are read in. */
export function useHomeCountry(item: Handle): string {
  const userSettings = useAuthStore((s) => s.user?.settings) as Record<string, unknown> | undefined;
  const pref = item.data.settings.phone_country;
  return useMemo(() => homeCountry({ phone_country: pref }, userSettings), [pref, userSettings]);
}

export const INTERACTION_META: Record<InteractionType, { label: string; verb: string; icon: LucideIcon }> = {
  call: { label: "Call", verb: "Called", icon: Phone },
  message: { label: "Message", verb: "Messaged", icon: MessageSquare },
  meeting: { label: "Met up", verb: "Met up", icon: Users },
  email: { label: "Email", verb: "Emailed", icon: Mail },
  other: { label: "Other", verb: "Caught up", icon: Sparkles },
};

export const REL_LABELS: Record<string, string> = {
  partner: "Partner",
  spouse: "Spouse",
  child: "Child",
  parent: "Parent",
  sibling: "Sibling",
  friend: "Friend",
  colleague: "Colleague",
  manager: "Manager",
  report: "Reports to them",
  relative: "Relative",
  other: "Other",
};

// ------------------------------------------------------------------ misc

export function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function safeFilename(s: string): string {
  return (s || "Contacts").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) || "Contacts";
}

/** Is focus in something you type into (so single-key shortcuts stay off)? */
export function typingTarget(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  return t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
}

export function sheetOpen(): boolean {
  return !!document.querySelector('[role="dialog"][aria-modal="true"]');
}

/** The element's own width (layouts follow the space they get, not the
 *  viewport — the person page shares the screen with the list and the AI
 *  panel on a desktop). 0 until measured. */
export function useWidth(ref: RefObject<HTMLElement | null>, remeasure?: unknown): number {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const next = Math.round(entries[0]?.contentRect.width ?? 0);
      setW((prev) => (Math.abs(prev - next) > 1 ? next : prev));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, remeasure]);
  return w;
}
