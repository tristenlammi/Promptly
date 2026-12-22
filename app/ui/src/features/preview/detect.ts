import { checkPreviewUrl } from "./url";

/** Of a terminal's output, only this much of the end is kept for scanning (per terminal). */
export const SCAN_TAIL = 4000;
/** At most this many addresses are remembered per workspace. */
export const MAX_DETECTED = 6;

// CSI sequences (colours, cursor), OSC sequences (titles, links) and lone escapes.
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

// eslint-disable-next-line no-control-regex
const URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}(?:\/[^\s"'<>`\x00-\x1f]*)?/gi;

/**
 * Loopback addresses a dev server printed, in order of appearance, without duplicates.
 * Colours are removed first; anything that is not `localhost` or `127.0.0.1` is ignored.
 * Only the last {@link SCAN_TAIL} characters are looked at.
 */
export function detectLocalUrls(output: string): string[] {
  const text = stripAnsi(output.slice(-SCAN_TAIL * 2)).slice(-SCAN_TAIL);
  const found: string[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const cleaned = m[0].replace(/[.,;:)\]}]+$/, "");
    const c = checkPreviewUrl(cleaned);
    if (c.ok && !found.includes(c.url)) found.push(c.url);
  }
  return found;
}
