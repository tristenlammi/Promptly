// What the check-up asks about leaks. The only thing that leaves is the first
// five characters of a password's SHA-1, through your server, with padded replies.
import { hex } from "./bytes";
import { baseDomain } from "./match";

export async function sha1Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s) as Uint8Array<ArrayBuffer>);
  return hex(new Uint8Array(d)).toUpperCase();
}

/** Range lookup: the server (and HIBP) only ever see the first five characters.
 *  Padding entries come back with a count of 0 and are ignored. */
export async function breachCount(password: string, range: (prefix: string) => Promise<string>): Promise<number> {
  const h = await sha1Hex(password);
  const text = await range(h.slice(0, 5));
  const suffix = h.slice(5);
  for (const line of text.split(/\r?\n/)) {
    const [s, c] = line.trim().split(":");
    if (s === suffix) return Number(c) || 0;
  }
  return 0;
}

export type TwoFaDirectory = Record<string, { documentation?: string; methods?: string[] }>;

export function supports2fa(host: string, dir: TwoFaDirectory): { doc?: string } | null {
  const d = baseDomain(host) ?? host;
  const e = dir[d] ?? dir[host];
  return e ? { doc: e.documentation } : null;
}
