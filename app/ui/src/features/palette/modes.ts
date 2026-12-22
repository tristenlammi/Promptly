export type Mode = "all" | "commands" | "threads" | "projects" | "files" | "shortcuts";

/** The first character of the box picks the mode. */
const PREFIX: Record<string, Mode> = {
  ">": "commands",
  "@": "threads",
  "#": "projects",
  "/": "files",
  "?": "shortcuts",
};

export const MODE_PREFIX: Record<Exclude<Mode, "all">, string> = {
  commands: ">",
  threads: "@",
  projects: "#",
  files: "/",
  shortcuts: "?",
};

export const MODE_LABEL: Record<Mode, string> = {
  all: "Everything",
  commands: "Commands",
  threads: "Threads",
  projects: "Projects",
  files: "Files",
  shortcuts: "Keyboard shortcuts",
};

export interface ParsedQuery {
  mode: Mode;
  /** What is searched for: the box without its prefix. */
  text: string;
}

/**
 * Reads the box. `filesAvailable` is false when nothing can open a file: then "/" is just a
 * character and files are not a mode.
 */
export function parseQuery(raw: string, filesAvailable = true): ParsedQuery {
  const first = raw.charAt(0);
  const mode = PREFIX[first];
  if (!mode || (mode === "files" && !filesAvailable)) return { mode: "all", text: raw.trim() };
  return { mode, text: raw.slice(1).trim() };
}
