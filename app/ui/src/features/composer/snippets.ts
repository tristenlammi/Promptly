/**
 * A piece of the terminal's output the person sends with a message: what a command printed,
 * an error, a failing test. It goes to the agent as a block of text, so every agent can read
 * it, and the agent need not run the command again to see it.
 */
export interface TerminalSnippet {
  /** The terminal tab it came from. */
  title: string;
  text: string;
}

/** The most of one snippet that is sent. What is cut is cut from the start: the end of a
 *  command's output is where the error is. */
export const MAX_SNIPPET_CHARS = 20_000;
export const TERMINAL_BLOCK = "[Terminal output";

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g");

/** The text as it is kept: colours and trailing blanks gone, cut to the limit. Null when empty. */
export function snippetOf(title: string, raw: string): TerminalSnippet | null {
  let text = raw
    .replace(ANSI, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
  if (!text.trim()) return null;
  if (text.length > MAX_SNIPPET_CHARS) text = `…${text.slice(-MAX_SNIPPET_CHARS)}`;
  return { title: title.trim().slice(0, 60) || "terminal", text };
}

export function snippetLines(s: TerminalSnippet): number {
  return s.text.split("\n").length;
}

/** The block of text that goes to the agent with the message. */
export function snippetText(s: TerminalSnippet): string {
  return `${TERMINAL_BLOCK} from the "${s.title}" tab of the person's terminal]\n${s.text}`;
}
