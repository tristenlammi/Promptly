import type { HomeWidget } from "@/api/home";
import type { Limits } from "@/components/board/grid";
import { rows } from "@/components/board/layout";

/**
 * How large each card of a home starts, and how small and large it can be
 * made. From the card alone, so Today knows it without knowing the home.
 */

/** A line in a card: a device with its switch, an automation. */
export const LINE = 44;
/** The rows for this many lines. */
export const linesHigh = (n: number, extra = 0) => rows(Math.max(1, n) * LINE + extra);

export interface Start {
  /** Columns (of three cells) and half rows on a computer; columns of two on a phone. */
  w: 1 | 2;
  h: number;
  phone: { w: 1 | 2; h: number };
}
const start = (w: 1 | 2, h: number, pw: 1 | 2 = w, ph = h): Start => ({ w, h, phone: { w: pw, h: ph } });

const domainOf = (w: Pick<HomeWidget, "key">) => (w.key ?? "").replace(/^[^/]*\//, "").split(".")[0];

/** ``n``: how many lines it has to show, where that is known. */
export function startOf(w: Pick<HomeWidget, "type" | "size" | "key" | "items">, n = 3): Start {
  const { size } = w;
  switch (w.type) {
    case "device": {
      const domain = domainOf(w);
      if (domain === "sensor") return size === "s" ? start(1, 2) : start(2, size === "m" ? 3 : 4);
      if (domain === "climate") return size === "s" ? start(1, 2) : size === "m" ? start(2, 2) : start(2, 4);
      if (domain === "light" || domain === "media_player" || domain === "cover" || domain === "fan") return size === "s" ? start(1, 2) : size === "m" ? start(2, 2) : start(2, 3);
      return size === "s" ? start(1, 2) : start(2, 2);
    }
    case "room":
      return size === "s" ? start(1, 2) : size === "m" ? start(2, 2) : start(2, Math.max(3, Math.min(5, linesHigh(Math.ceil(n / 2), 60))), 2, Math.min(6, linesHigh(n, 60)));
    case "scenes":
      return (w.items?.length ?? 0) === 1 && size === "s" ? start(1, 1) : size === "m" ? start(1, 2, 2, 2) : start(2, n > 6 ? 3 : 2, 2, n > 4 ? 3 : 2);
    case "group":
      return start(2, linesHigh(Math.ceil(n / 2)), 2, linesHigh(Math.min(n, 6)));
    case "music":
      return size === "s" ? start(1, 2, 2, 2) : start(2, size === "m" ? 2 : 3);
    case "lights":
      return start(1, 2);
    case "doors":
    case "batteries":
      return start(1, linesHigh(Math.min(n, 6)), 2);
    case "automations":
      return start(1, linesHigh(Math.min(n, 4)), 2);
    default:
      return start(2, 3);
  }
}

/** In cells: three to a column on a computer, two on a phone. */
export function limitsOf(w: Pick<HomeWidget, "type" | "size" | "key" | "items">): Partial<Limits> {
  // Two cells wide it needs its second row; from three on, one line is enough.
  const line = (cells: number) => (cells < 3 ? 2 : 1);
  switch (w.type) {
    case "device":
      return { w: 2, h: line, mostW: 12, mostH: ({ sensor: 8, climate: 8, media_player: 5, light: 4 } as Record<string, number>)[domainOf(w)] ?? 3 };
    case "room":
      return { w: 2, h: 2, mostH: 12 };
    case "scenes":
      return (w.items?.length ?? 0) === 1 ? { w: 2, h: 1, mostW: 6, mostH: 2 } : { w: 3, h: (cells) => (cells < 4 ? 2 : 1), mostH: 6 };
    case "lights":
      return { w: 2, h: 2, mostW: 9, mostH: 6 };
    case "music":
      return { w: 3, h: 2, mostW: 12, mostH: 6 };
    default:
      return { w: 3, h: 2, mostH: 12 };
  }
}
