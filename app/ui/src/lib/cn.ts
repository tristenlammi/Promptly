import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Teach tailwind-merge the custom text sizes so `text-sm` and `text-fg-muted` are not seen as
// the same group (both start with `text-`).
const twMerge = extendTailwindMerge({
  extend: {
    theme: { spacing: ["control", "small", "row", "row2", "head"], radius: ["row", "btn", "box", "card", "dlg", "tile"] },
    classGroups: {
      "font-size": [{ text: ["2xs", "xs", "sm", "base", "md", "lg", "xl", "2xl"] }],
    },
  },
});

/** Joins class names; later Tailwind classes win over earlier ones that conflict. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
