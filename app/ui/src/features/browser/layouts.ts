import type { Layout } from "./store";

/** The layouts to choose from, as "Change layout" and the settings say them. */
export const LAYOUT_CHOICES: { value: Layout; label: string; about: string }[] = [
  { value: "row", label: "One row", about: "The switch, the address and the window buttons share one line, so the page gets the most height with bookmarks still along the top." },
  { value: "rows", label: "Two rows", about: "Closest to other browsers, so there is nothing to learn. The address box is the widest, and it costs one more row above the page." },
  { value: "side", label: "Sidebar", about: "The address and the tabs are at the side, the bookmarks stay along the top, and the page lies like a sheet of paper. The calmest to look at. The address box is short." },
  { value: "tall", label: "Full height", about: "The tabs take the whole height of the window, like Chrome's vertical tabs. The address and the bookmarks lie beside them, over the page they belong to, and the switch is three small icons." },
];
