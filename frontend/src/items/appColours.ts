// Plain data: the Passwords page reads it too.

/**
 * Each app's usual colour. What belongs together has one colour, and each app
 * its own shade of it. White reads on every one (``appColours.test.ts``).
 */
export const USUAL: Record<string, string> = {
  // Promptly itself: terracotta.
  today: "#D97757",
  chat: "#C2613E",
  automations: "#C13E2E",
  projects: "#C96124",
  workspaces: "#9B462D",
  // People: blue to purple.
  rooms: "#5B62E0",
  porch: "#7850DA",
  contacts: "#9860D0",
  mail: "#584FBF",
  // The day: blue.
  calendar: "#188CEB",
  tasks: "#236ADE",
  clock: "#1894CD",
  habits: "#205FAE",
  // What is kept: teal.
  files: "#0791A0",
  photos: "#037879",
  notes: "#039B8C",
  journal: "#00646D",
  forms: "#00829E",
  passwords: "#097463",
  // Body and food: red and pink.
  health: "#DF3C6C",
  workout: "#DE3C37",
  meals: "#BD3571",
  mealplan: "#B6303E",
  // Out and about: green.
  maps: "#17933E",
  places: "#067D51",
  trip: "#509B31",
  // To learn and play: purple to pink.
  study: "#9634B1",
  flashcards: "#C046B4",
  boardgames: "#BF308F",
  // The house: amber.
  home: "#B47D00",
  budget: "#BC6800",
};

const nameOf = (id: string) => `--app-${id}`;

/** An app's colour for its ``Mark``, and nowhere else: the person's own
 *  (``wearAppColours``), or the usual one. */
export const APP_COLOURS: Record<string, string> = Object.fromEntries(Object.entries(USUAL).map(([id, hex]) => [id, `var(${nameOf(id)}, ${hex})`]));

/** To pick from; any other colour can be had too. */
export const PICKS: [name: string, hex: string][] = [
  ["Terracotta", "#C2613E"],
  ["Red", "#DE4B3F"],
  ["Rose", "#D0506A"],
  ["Pink", "#C24C97"],
  ["Purple", "#9A55C4"],
  ["Indigo", "#5B62E0"],
  ["Blue", "#2F7FE0"],
  ["Sky", "#2186B8"],
  ["Teal", "#128B8B"],
  ["Green", "#23935A"],
  ["Olive", "#6A8F2C"],
  ["Amber", "#B07C10"],
  ["Brown", "#96684A"],
  ["Grey", "#6F7683"],
];

/** What was saved, without what is no app or no colour. */
export function ownColours(saved: unknown): Record<string, string> {
  if (!saved || typeof saved !== "object") return {};
  return Object.fromEntries(Object.entries(saved).filter(([id, hex]) => id in USUAL && typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex)));
}

/** Puts the person's own colours on the page: every mark follows at once. */
export function wearAppColours(saved: unknown): void {
  const own = ownColours(saved);
  const { style } = document.documentElement;
  for (const id of Object.keys(USUAL)) {
    if (own[id]) style.setProperty(nameOf(id), own[id]);
    else style.removeProperty(nameOf(id));
  }
}
