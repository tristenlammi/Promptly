import { useState } from "react";

import { useAuthStore } from "@/store/authStore";

import { personName, type KnownPerson, type Person } from "./api";

export type People = Record<string, KnownPerson>;

/** Calm, and none of them the app's own orange: that one means something here. */
const TINTS = ["#4F7FE0", "#2F9E6E", "#8E6FB5", "#C2668A", "#A8842C", "#3E95A0", "#B25C5C", "#6B7FA6"];

function tintOf(addr: string): string {
  let n = 0;
  for (const c of addr.toLowerCase()) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return TINTS[n % TINTS.length];
}

export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  return (words.length === 1 ? [...words[0]].slice(0, 1) : [[...words[0]][0], [...words[words.length - 1]][0]]).join("").toUpperCase();
}

/** The name you gave them in Contacts, else the one they write themselves with. */
export function shownName(person: Person, people: People): string {
  return people[person.addr.toLowerCase()]?.name || personName(person);
}

/** Their picture when you know them, otherwise their initials. Yours is your Promptly picture. */
export function Face({ person, people, own = false, size = 40 }: { person: Person; people: People; own?: boolean; size?: number }) {
  const mine = useAuthStore((s) => (own ? s.user?.avatar_url : null));
  const src = mine || people[person.addr.toLowerCase()]?.photo;
  const [broken, setBroken] = useState<string | null>(null);
  const box = { width: size, height: size };
  if (src && src !== broken) return <img src={src} alt="" loading="lazy" draggable={false} onError={() => setBroken(src)} style={box} className="em-face" />;
  return (
    <span aria-hidden data-tint style={{ ...box, fontSize: Math.round(size * 0.36), "--who": tintOf(person.addr || person.name) } as React.CSSProperties} className="em-face">
      {initials(shownName(person, people))}
    </span>
  );
}
