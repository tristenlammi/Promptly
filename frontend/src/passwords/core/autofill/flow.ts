// A sign-in that continues across pages (plan 6.3). Per tab: which item was chosen,
// and what's been filled, so step 2 fills with the same item and no second choice.
// Holds an item id and timestamps, never a secret.

export type TabFlow = { itemId: string; host: string; filled: string[]; at: number; otpDone?: boolean };
const TTL_MS = 5 * 60 * 1000;

export function flowFor(flow: TabFlow | undefined, host: string, sameSite: (a: string, b: string) => boolean, now = Date.now()): TabFlow | null {
  if (!flow) return null;
  if (now - flow.at > TTL_MS) return null;
  if (flow.host !== host && !sameSite(flow.host, host)) return null;
  return flow;
}

export function advance(flow: TabFlow, roles: string[], now = Date.now()): TabFlow {
  return { ...flow, filled: [...new Set([...flow.filled, ...roles])], at: now };
}

/** The flow after filling on this page: the same item on the same site carries on, and
 *  anything else starts again. Never restores an earlier item. */
export function afterFill(prev: TabFlow | undefined, itemId: string, host: string, roles: string[], sameSite: (a: string, b: string) => boolean, now = Date.now()): TabFlow {
  const live = flowFor(prev, host, sameSite, now);
  if (live && live.itemId === itemId) return { ...advance(live, roles, now), host };
  return { itemId, host, filled: [...new Set(roles)], at: now };
}

/** Plan 6.3: once the password's gone in and the page has moved on, what about the 2FA
 *  code? A page with a code box gets it filled, by the person, from the same item. A
 *  page with no box gets it on the clipboard, once. A password box still on screen means
 *  we're not past that step yet, or the login failed, so nothing happens. */
export function codeStep(flow: TabFlow | null, hasTotp: boolean, page: { hasCodeField: boolean; hasPasswordField: boolean }): "copy" | "wait" | "none" {
  if (!flow || !hasTotp || flow.otpDone) return "none";
  if (!flow.filled.includes("password")) return "none";
  if (flow.filled.includes("otp") || flow.filled.includes("otp-digit")) return "none";
  if (page.hasCodeField || page.hasPasswordField) return "wait";
  return "copy";
}

/** The steps of signing in that may be filled as a page opens, and which boxes each has.
 *  Never a form where a password is chosen or changed. */
const OPEN_STEPS: Record<string, string[]> = { signin: ["username", "password"], "email-first": ["username"], "password-next": ["password"] };

export const openSteps = (kind: string | undefined): string[] => OPEN_STEPS[kind ?? ""] ?? [];

/** An address only a home or office network has: a private IP address, a single name, or an
 *  ending no public site can have. Nothing proves which computer answers there. */
export function isHomeHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
  }
  if (h.startsWith("[")) return h === "[::1]" || /^\[f[cd][0-9a-f]{2}:/.test(h);
  if (/^[a-z0-9_-]+$/.test(h)) return true;
  return /^[^.].*\.(local|lan|home|internal|home\.arpa)$/.test(h);
}

export type OpenLogin = { id: string; kind: string; optedIn: boolean; reprompt: boolean; downgrade: boolean; username?: string; usedAt?: number };
export type OpenRules = {
  /** The setting for every login. Off, only a login that asks for it itself is filled. */
  everyLogin: boolean;
  /** Plain http, on these addresses and no others. */
  allowPlainHttp?: (url: URL) => boolean;
  /** The step before, in this tab: the username someone typed, or the login we filled. */
  typedUser?: string;
  flowItem?: string;
};

/** Plan 6.6: which login goes in as a page opens, if any. Only the exact host and port, in the
 *  top frame, over https unless the caller allows this address. Anything looser needs a person.
 *  With several, it's the one last used here, so a page can't pick between accounts by loading.
 *  ``lone``: a password step with nothing known about the step before it, so the page has to
 *  say for itself that it's a way in (a settings page can hold one password box too). */
export function loginToFillOnOpen(page: { url: string; frameId: number; kind?: string }, matches: OpenLogin[], rules: OpenRules): { id: string; lone: boolean } | null {
  if (page.frameId !== 0 || !openSteps(page.kind).length) return null;
  let url: URL;
  try {
    url = new URL(page.url);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && rules.allowPlainHttp?.(url))) return null;
  // Without the setting, one login has to be the only one this page could mean.
  if (!rules.everyLogin && (matches.length !== 1 || !matches[0].optedIn)) return null;
  let here = matches.filter((m) => m.kind === "host" || m.kind === "exact");
  let lone = false;
  if (page.kind === "email-first") here = here.filter((m) => m.username);
  if (page.kind === "password-next") {
    if (rules.typedUser !== undefined) here = here.filter((m) => m.username === rules.typedUser);
    else if (rules.flowItem !== undefined) here = here.filter((m) => m.id === rules.flowItem);
    else lone = true;
  }
  const used = here.filter((m) => m.usedAt).sort((a, b) => b.usedAt! - a.usedAt!);
  const m = here.length === 1 ? here[0] : used[0];
  if (!m || m.reprompt || m.downgrade) return null;
  return { id: m.id, lone: lone && !!m.username };
}

export type NextAction = { fill: string[]; copyOtp: boolean };

/** After a fill, what the user would want next for this kind of form. */
export function nextFor(kind: string, hasOtp: boolean, flow: TabFlow | null): NextAction {
  if (kind === "otp") return { fill: ["otp"], copyOtp: false };
  if (kind === "email-first") return { fill: ["username"], copyOtp: false };
  if (kind === "password-next") return { fill: ["password"], copyOtp: false };
  if (kind === "signin") {
    const done = flow?.filled ?? [];
    const fill = ["username", "password"].filter((r) => !done.includes(r) || r === "password");
    // Most sites go straight to a 2FA page; have the code ready.
    return { fill, copyOtp: hasOtp };
  }
  return { fill: [], copyOtp: false };
}
